/**
 * Python/pytest adapter — deterministic AST collector (Phase 8 task C3).
 *
 * Primary substrate: native tree-sitter (`tree-sitter` + `tree-sitter-python`,
 * optionalDependencies). Both are loaded LAZILY inside a guarded `require` so a
 * workspace without the optional deps still loads this module.
 *
 * Earned fallback (D-20261112-3): when the native modules are missing or fail
 * to load, the collector spawns `python3 -c <AST_SCRIPT> <file>` and parses the
 * module with the stdlib `ast` module. It also covers the native WALK failing:
 * tree-sitter can break for infrastructure reasons — under jest the binding
 * can hand back an undefined rootNode for a parse that actually succeeded
 * (upstream node-tree-sitter #181, unfixed in 0.22.4/0.25.1) — and the
 * fallback answers the same question. Both substrates produce the same JSON
 * shape internally, so the evidence assembly below is substrate-independent.
 *
 * Guardrails mirrored from the TypeScript adapter: adapter -> core only,
 * deterministic (no clock, no randomness, no I/O beyond reading the file and
 * an optional coverage report), the test file is never executed.
 */

import { execFileSync } from 'child_process';
import { createRequire } from 'module';
import { readFileSync } from 'fs';
import { basename } from 'path';

import {
  AnalysisOutput,
  AnalysisStatus,
  AnalysisSubject,
  AnalysisSummary,
  CapabilityStatus,
  ClassificationSource,
  Completeness,
  TestType,
} from '../../core/analysis';
import {
  Availability,
  CollectionStatus,
  DeclarationState,
  EvidenceCoverage,
  EvidenceLocation,
  EvidenceStrength,
  ExceptionSpecificity,
  Provenance,
  deriveAvailability,
  makeEvidenceRecord,
} from '../../core/evidence';
import { intersectLines, lineCount, toLineSet } from '../../core/coverage-math';
import {
  ANALYZER_ID,
  ANALYSIS_SCOPE,
  COLLECTOR_VERSION,
  CUSTOM_HELPER_REASON,
  EVIDENCE_ASSERTION_COUNT,
  EVIDENCE_MOCK_INTERCEPTION_UNVERIFIED,
  EVIDENCE_UNESTABLISHED_ASSERTION,
  FIXTURE_ARG_PARAMETRIZE,
  INDIRECT_PARAMETRIZE,
  MIXED_PARAMETRIZE,
  NON_LITERAL_PARAMETRIZE,
  NO_MUTATION_REPORT,
  SUPPORTED_ASSERTION_FORMS,
  SUPPORTED_FRAMEWORKS,
  UNRESOLVED_CALL_REASON,
  UNSUPPORTED_FORM_GAP,
  UNPARSEABLE_REPORT_GAP,
  REASON_NESTED_BLOCK,
  REASON_CALLBACK,
  REASON_LOOP_CANDIDATE,
  classifyPythonDeclarationState,
  gapReason,
} from './support';

/** Assertion method names from the supported form list (`self.assertEqual` -> `assertEqual`). */
const ASSERTION_METHODS: ReadonlySet<string> = new Set(
  SUPPORTED_ASSERTION_FORMS.map((form) => (form.startsWith('self.') ? form.slice(5) : '')).filter(Boolean),
);

/** AD-2 C12: common Python builtins excluded from unresolved-call classification. */
const PYTHON_BUILTINS: ReadonlySet<string> = new Set([
  'ArithmeticError',
  'AssertionError',
  'AttributeError',
  'BaseException',
  'BlockingIOError',
  'BrokenPipeError',
  'BufferError',
  'BytesWarning',
  'ChildProcessError',
  'ConnectionAbortedError',
  'ConnectionError',
  'ConnectionRefusedError',
  'ConnectionResetError',
  'DeprecationWarning',
  'EOFError',
  'EnvironmentError',
  'Exception',
  'FileExistsError',
  'FileNotFoundError',
  'FloatingPointError',
  'FutureWarning',
  'GeneratorExit',
  'IOError',
  'ImportError',
  'ImportWarning',
  'IndentationError',
  'IndexError',
  'InterruptedError',
  'IsADirectoryError',
  'KeyError',
  'KeyboardInterrupt',
  'LookupError',
  'MemoryError',
  'ModuleNotFoundError',
  'NameError',
  'NotADirectoryError',
  'NotImplementedError',
  'OSError',
  'OverflowError',
  'PendingDeprecationWarning',
  'PermissionError',
  'ProcessLookupError',
  'RecursionError',
  'ReferenceError',
  'ResourceWarning',
  'RuntimeError',
  'RuntimeWarning',
  'StopAsyncIteration',
  'StopIteration',
  'SyntaxError',
  'SyntaxWarning',
  'SystemError',
  'SystemExit',
  'TabError',
  'TimeoutError',
  'TypeError',
  'UnboundLocalError',
  'UnicodeDecodeError',
  'UnicodeEncodeError',
  'UnicodeError',
  'UnicodeTranslateError',
  'UnicodeWarning',
  'UserWarning',
  'ValueError',
  'Warning',
  'ZeroDivisionError',
  'abs',
  'aiter',
  'all',
  'anext',
  'any',
  'ascii',
  'bin',
  'bool',
  'breakpoint',
  'bytearray',
  'bytes',
  'callable',
  'chr',
  'classmethod',
  'compile',
  'complex',
  'delattr',
  'dict',
  'dir',
  'divmod',
  'enumerate',
  'eval',
  'exec',
  'filter',
  'float',
  'format',
  'frozenset',
  'getattr',
  'globals',
  'hasattr',
  'hash',
  'help',
  'hex',
  'id',
  'input',
  'int',
  'isinstance',
  'issubclass',
  'iter',
  'len',
  'list',
  'locals',
  'map',
  'max',
  'memoryview',
  'min',
  'next',
  'object',
  'oct',
  'open',
  'ord',
  'pow',
  'print',
  'property',
  'range',
  'repr',
  'reversed',
  'round',
  'set',
  'setattr',
  'slice',
  'sorted',
  'staticmethod',
  'str',
  'sum',
  'super',
  'tuple',
  'type',
  'vars',
  'zip',
]);

/* ------------------------------------------------------------------ *
 * Substrate loading (lazily, optional-safe)
 * ------------------------------------------------------------------ */

/** Minimal surface of the tree-sitter API the collector uses. */
interface StNode {
  readonly type: string;
  /** tree-sitter sets this on the root when any ERROR/MISSING node was recovered. */
  readonly hasError?: boolean;
  readonly startPosition: { readonly row: number };
  /** End of the node: the last row it spans (0-based). */
  readonly endPosition: { readonly row: number };
  readonly text: string;
  childForFieldName(name: string): StNode | null;
  childCount: number;
  child(index: number): StNode | null;
  /** children is lazily exposed; defensive optional per C5 flake diagnosis (can be undefined under some worker states). */
  children?: StNode[];
}

/**
 * The tree-sitter module surface the collector uses: the parser constructor
 * (the module's own export in tree-sitter 0.22.x) and the `Tree` class whose
 * prototype carries the `rootNode` getter.
 */
interface TreeSitterModule {
  Parser?: new () => {
    setLanguage(lang: unknown): void;
    parse(src: string): { rootNode: StNode | undefined };
  };
  Tree?: { prototype: object };
}

interface ParsedPython {
  tests: PythonTest[];
  totalAsserts: number;
  /**
   * D-20261217-2 (P5.4 ruling B): true when the python3-ast fallback produced
   * this parse. The fallback omits/flattens signals (unestablished/candidate
   * fields, mockDependentCount), so omission there is MISSING EVIDENCE
   * (unavailable), never verified absence.
   */
  fallbackSubstrate?: boolean;
}

export interface ParsedPythonCoverage {
  value: number[];
  provider: 'lcov' | 'coverage.py';
  providerVersion?: string;
  sourceRevision?: string;
}

/** D10: how many assertions a declaration holds, and how EACH one was established. */
interface AssertCount {
  total: number;
  strength: EvidenceStrength[];
  /** AD-2 C12: same-file custom helper calls counted as assertions. */
  helperCallCount: number;
  /** AD-2 C12: unresolved simple-name calls (no fabrication). */
  unresolvedCallReasons: string[];
  /**
   * Plan D (task 4) — recognized DIRECT assertions (assert statements, assert*
   * method calls, pytest.raises) whose execution the static shape does not
   * establish. Mirrors the TS collector's `unestablished_assertions`; helper
   * calls and unresolved calls are NOT here (those are `unclassified_constructs`).
   * Optional: the python3-ast fallback substrate does not classify nesting, so its
   * records omit this (treated as count 0 — no signal, never a false positive).
   */
  unestablished?: { count: number; categories: UnestablishedCategory[] };
  /**
   * Plan D (task 4/6) — D1 loop-candidate supply (candidate-only, Q1). Optional
   * for the same reason as `unestablished`.
   */
  candidates?: AssertCandidate[];
  /**
   * ADR-050 — count of recognized assertions whose truth depends on mock/spy
   * interception (binding roots at a collected mock construction). Diagnostic
   * context only; never changes `established`. Optional (fallback omits).
   */
  mockDependentCount?: MockDependentAssertion;
  /**
   * CT-EXC-001 — exception specificity for pytest.raises and assertRaises
   * assertions. Present-only: only set when an exception-accepting assertion
   * is detected. Optional (fallback omits).
   */
  exceptionSpecificity?: ExceptionSpecificity[];
}

/** Plan D (task 4) — the reason class behind an unestablished assertion. */
type UnestablishedCategory = 'callback' | 'nested' | 'loop';

/** Plan D (task 4/6) — one D1 loop-candidate record. */
interface AssertCandidate {
  loop_form: string;
  proof: string;
  line: number;
  /**
   * Plan D.1 (K1/K2/K3) — DIRECT-tier static size proof fields. Present only
   * when the loop iterates an identifier/attribute proven non-empty by a strict
   * `len()` size assertion placed straight-line before the loop, with no
   * intervening write/alias/mutating call on the binding (K2).
   */
  binding_key?: string;
  size_literal?: string;
  size_line?: number;
}

interface PythonTest {
  name: string;
  line: number;
  /** Inclusive last line of the declaration body — the span coverage intersects. */
  end: number;
  given: boolean;
  asserts: AssertCount;
  /** Framework inferred from this declaration's syntax (pytest vs unittest). */
  framework: string;
  /** AD-2 C5: present-only when a parametrize decorator is detected. */
  cases?: { count: number; reason?: string };
  /** AD-2 C5 row 62: plain def with fixture-provided arg, no conftest (no parametrize). */
  fixtureArgReason?: string;
  /** WP3 task 6 (R1/R2): present-only declared state from a recognized decorator. */
  declarationState?: DeclarationState;
}

/** stdlib-ast fallback script: emits the SAME JSON shape the tree-sitter walk builds. */
const AST_SCRIPT = [
  'import ast, json, sys',
  'METHODS = set(sys.argv[2].split(",")) if len(sys.argv) > 2 else set()',
  'PY_BUILTINS = set(["ArithmeticError","AssertionError","AttributeError","BaseException","BlockingIOError","BrokenPipeError","BufferError","BytesWarning","ChildProcessError","ConnectionAbortedError","ConnectionError","ConnectionRefusedError","ConnectionResetError","DeprecationWarning","EOFError","EnvironmentError","Exception","FileExistsError","FileNotFoundError","FloatingPointError","FutureWarning","GeneratorExit","IOError","ImportError","ImportWarning","IndentationError","IndexError","InterruptedError","IsADirectoryError","KeyError","KeyboardInterrupt","LookupError","MemoryError","ModuleNotFoundError","NameError","NotADirectoryError","NotImplementedError","OSError","OverflowError","PendingDeprecationWarning","PermissionError","ProcessLookupError","RecursionError","ReferenceError","ResourceWarning","RuntimeError","RuntimeWarning","StopAsyncIteration","StopIteration","SyntaxError","SyntaxWarning","SystemError","SystemExit","TabError","TimeoutError","TypeError","UnboundLocalError","UnicodeDecodeError","UnicodeEncodeError","UnicodeError","UnicodeTranslateError","UnicodeWarning","UserWarning","ValueError","Warning","ZeroDivisionError","abs","aiter","all","anext","any","ascii","bin","bool","breakpoint","bytearray","bytes","callable","chr","classmethod","compile","complex","delattr","dict","dir","divmod","enumerate","eval","exec","filter","float","format","frozenset","getattr","globals","hasattr","hash","help","hex","id","input","int","isinstance","issubclass","iter","len","list","locals","map","max","memoryview","min","next","object","oct","open","ord","pow","print","property","range","repr","reversed","round","set","setattr","slice","sorted","staticmethod","str","sum","super","tuple","type","vars","zip"])',
  'CUSTOM_HELPER_REASON = "custom assertion helper call"',
  'UNRESOLVED_CALL_REASON = "unresolved call"',
  'def decs(node):',
  '    out = []',
  '    for d in getattr(node, "decorator_list", []):',
  '        f = d.func if isinstance(d, ast.Call) else d',
  '        name = getattr(f, "id", None) or getattr(f, "attr", None)',
  '        out.append(name)',
  '    return out',
  'HELPERS = (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Lambda)',
  'def is_direct_assertion_node(n):',
  '    if isinstance(n, ast.Assert):',
  '        return True',
  '    if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute):',
  '        attr = n.func.attr',
  '        if attr in METHODS:',
  '            return True',
  '        if attr == "raises" and isinstance(n.func.value, ast.Name) and n.func.value.id == "pytest":',
  '            return True',
  '    return False',
  'def body_has_direct_assert(node):',
  '    if is_direct_assertion_node(node):',
  '        return True',
  '    if isinstance(node, ast.Constant):',
  '        return False',
  '    for child in ast.iter_child_nodes(node):',
  '        if body_has_direct_assert(child):',
  '            return True',
  '    return False',
  'def count_body_asserts(fn):',
  '    total = 0',
  '    body = getattr(fn, "body", None)',
  '    if not body:',
  '        return 0',
  '    stack = list(body)',
  '    while stack:',
  '        n = stack.pop()',
  '        if isinstance(n, ast.Constant):',
  '            continue',
  '        if is_direct_assertion_node(n):',
  '            total += 1',
  '        stack.extend(ast.iter_child_nodes(n))',
  '    return total',
  'def collect_file_defs(tree):',
  '    helper_names = set()',
  '    defined_names = set()',
  '    helper_body_asserts = {}',
  '    def walk(n):',
  '        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)):',
  '            defined_names.add(n.name)',
  '            if body_has_direct_assert(n):',
  '                helper_names.add(n.name)',
  '                helper_body_asserts[n.name] = count_body_asserts(n)',
  '            for a in n.args.args + n.args.kwonlyargs + n.args.posonlyargs:',
  '                defined_names.add(a.arg)',
  '            if n.args.vararg: defined_names.add(n.args.vararg.arg)',
  '            if n.args.kwarg: defined_names.add(n.args.kwarg.arg)',
  '        elif isinstance(n, ast.ClassDef):',
  '            defined_names.add(n.name)',
  '        elif isinstance(n, (ast.Import, ast.ImportFrom)):',
  '            for alias in n.names:',
  '                defined_names.add(alias.asname or alias.name.split(".")[0])',
  '        if isinstance(n, ast.Constant):',
  '            return',
  '        for child in ast.iter_child_nodes(n):',
  '            walk(child)',
  '    walk(tree)',
  '    return {"helperNames": helper_names, "definedNames": defined_names, "helperBodyAsserts": helper_body_asserts}',
  'def has_self_assert(fn):',
  '    # shortcut: node-walk body; skip strings/nested defs so snippet literals do not false-positive',
  '    def walk(node):',
  '        if isinstance(node, ast.Constant):',
  '            return False',
  '        if isinstance(node, HELPERS) and node is not fn:',
  '            return False',
  '        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute):',
  '            if node.func.attr.startswith("assert") and isinstance(node.func.value, ast.Name) and node.func.value.id == "self":',
  '                return True',
  '        for child in ast.iter_child_nodes(node):',
  '            if walk(child):',
  '                return True',
  '        return False',
  '    return walk(fn)',
  'BRANCHES = tuple(getattr(ast, n) for n in ("If", "For", "AsyncFor", "While", "Try", "TryStar", "Match", "match_case", "ExceptHandler", "comprehension", "IfExp") if hasattr(ast, n))',
  'def collect_pattern_identifiers(node, out_set):',
  '    if isinstance(node, ast.Name):',
  '        out_set.add(node.id)',
  '        return',
  '    if isinstance(node, (ast.Tuple, ast.List)):',
  '        for e in node.elts: collect_pattern_identifiers(e, out_set)',
  '        return',
  '    if isinstance(node, ast.Starred):',
  '        collect_pattern_identifiers(node.value, out_set)',
  '        return',
  '    for child in ast.iter_child_nodes(node):',
  '        if isinstance(child, ast.Name): out_set.add(child.id)',
  '        elif isinstance(child, (ast.Tuple, ast.List, ast.Starred)): collect_pattern_identifiers(child, out_set)',
  'def collect_local_names(node, out_set):',
  '    if isinstance(node, (ast.Assign, ast.AugAssign, ast.AnnAssign)):',
  '        targets = node.targets if isinstance(node, ast.Assign) else [node.target]',
  '        for t in targets: collect_pattern_identifiers(t, out_set)',
  '    elif isinstance(node, ast.NamedExpr):',
  '        if isinstance(node.target, ast.Name): out_set.add(node.target.id)',
  '    elif isinstance(node, (ast.For, ast.AsyncFor)):',
  '        collect_pattern_identifiers(node.target, out_set)',
  '    elif isinstance(node, ast.withitem) and node.optional_vars is not None:',
  '        collect_pattern_identifiers(node.optional_vars, out_set)',
  '    elif isinstance(node, ast.ExceptHandler) and node.name:',
  '        out_set.add(node.name)',
  '    elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):',
  '        out_set.add(node.name)',
  '    elif isinstance(node, (ast.Import, ast.ImportFrom)):',
  '        for alias in node.names: out_set.add(alias.asname or alias.name.split(".")[0])',
  '    if isinstance(node, ast.Constant):',
  '        return',
  '    for child in ast.iter_child_nodes(node):',
  '        collect_local_names(child, out_set)',
  'def count_asserts(fn, ctx=None):',
  '    out = {"total": 0, "strength": [], "helperCallCount": 0, "unresolvedCallReasons": []}',
  '    local_names = set()',
  '    if ctx is not None:',
  '        collect_local_names(fn, local_names)',
  '    def classify(node):',
  '        if isinstance(node, ast.Assert):',
  '            return "EXECUTION_ESTABLISHED"',
  '        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute):',
  '            attr = node.func.attr',
  '            if attr in METHODS:',
  '                return "EXECUTION_ESTABLISHED"',
  '            if attr == "raises":',
  '                if isinstance(node.func.value, ast.Name) and node.func.value.id == "pytest":',
  '                    return "EXECUTION_ESTABLISHED"',
  '                return "UNSUPPORTED"',
  '        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and ctx is not None:',
  '            name = node.func.id',
  '            if name in ctx["helperNames"]:',
  '                out["helperCallCount"] += 1',
  '                return "SYNTAX_OBSERVED"',
  '            if name not in ctx["definedNames"] and name not in local_names and name not in PY_BUILTINS:',
  '                if UNRESOLVED_CALL_REASON not in out["unresolvedCallReasons"]:',
  '                    out["unresolvedCallReasons"].append(UNRESOLVED_CALL_REASON)',
  '        return None',
  '    def walk(node, nested):',
  '        kind = classify(node)',
  '        if kind is not None:',
  '            out["total"] += 1',
  '            out["strength"].append("SYNTAX_OBSERVED" if nested else kind)',
  '            if ctx is not None and isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in ctx["helperNames"]:',
  '                body = ctx["helperBodyAsserts"].get(node.func.id, 0)',
  '                out["total"] += body',
  '                out["strength"].extend(["SYNTAX_OBSERVED"] * body)',
  '        for child in ast.iter_child_nodes(node):',
  '            walk(child, nested or isinstance(child, HELPERS) or isinstance(child, BRANCHES))',
  '    walk(fn, False)',
  '    return out',
  '# AD-2 C5: parametrize parsing (substrate parity with walkNative)',
  'def is_literal_constant(n):',
  '    if isinstance(n, ast.Constant):',
  '        return isinstance(n.value, (int, float, str, bool, type(None)))',
  '    if isinstance(n, ast.UnaryOp) and isinstance(n.op, (ast.UAdd, ast.USub)):',
  '        return is_literal_constant(n.operand)',
  '    return False',
  'def is_arithmetic_operand(n):',
  '    """P3-26: check if n is arithmetic-able (non-string literal or simple arithmetic)."""',
  '    if isinstance(n, ast.Constant) and isinstance(n.value, (int, float, bool, type(None))):',
  '        return True',
  '    if isinstance(n, ast.UnaryOp) and isinstance(n.op, (ast.UAdd, ast.USub)):',
  '        return is_arithmetic_operand(n.operand)',
  '    if isinstance(n, ast.BinOp) and isinstance(n.op, (ast.Add, ast.Sub, ast.Mult, ast.Div)):',
  '        return is_arithmetic_operand(n.left) and is_arithmetic_operand(n.right)',
  '    return False',
  'def is_literal_arithmetic(n):',
  '    """P3-26: check if n is binary +,-,*,/ of arithmetic operands."""',
  '    if not isinstance(n, ast.BinOp):',
  '        return False',
  '    if not isinstance(n.op, (ast.Add, ast.Sub, ast.Mult, ast.Div)):',
  '        return False',
  '    return is_arithmetic_operand(n.left) and is_arithmetic_operand(n.right)',
  'def is_literal_element(n):',
  '    if is_literal_constant(n):',
  '        return True',
  '    # P3-26: simple literal arithmetic (+, -, *, / of numerics)',
  '    if is_literal_arithmetic(n):',
  '        return True',
  '    if isinstance(n, (ast.Tuple, ast.List)):',
  '        return len(n.elts) == 0 or all(is_literal_element(e) for e in n.elts)',
  '    return False',
  'def classify_parametrize(d):',
  '    if not isinstance(d, ast.Call):',
  '        return {"kind": "non-literal", "count": 1, "reason": "non-literal parametrize values"}',
  '    indirect_true = False',
  '    for kw in d.keywords:',
  '        if kw.arg == "indirect":',
  '            if isinstance(kw.value, ast.Constant) and kw.value.value is True:',
  '                indirect_true = True',
  '            elif isinstance(kw.value, ast.Constant) and kw.value.value is False:',
  '                pass',
  '            else:',
  '                indirect_true = True',
  '    if indirect_true:',
  '        return {"kind": "indirect", "count": 1, "reason": "indirect=True parametrize"}',
  '    if len(d.args) >= 1:',
  '        a0 = d.args[0]',
  '        a0ok = (isinstance(a0, ast.Constant) and isinstance(a0.value, str)) or (isinstance(a0, ast.List) and all(isinstance(e, ast.Constant) and isinstance(e.value, str) for e in a0.elts))',
  '        if not a0ok:',
  '            return {"kind": "non-literal", "count": 1, "reason": "non-literal parametrize values"}',
  '    if len(d.args) < 2:',
  '        return {"kind": "non-literal", "count": 1, "reason": "non-literal parametrize values"}',
  '    argvalues = d.args[1]',
  '    if not isinstance(argvalues, ast.List):',
  '        return {"kind": "non-literal", "count": 1, "reason": "non-literal parametrize values"}',
  '    has_lit = any(is_literal_element(e) for e in argvalues.elts)',
  '    has_nonlit = any(not is_literal_element(e) for e in argvalues.elts)',
  '    if has_nonlit and has_lit:',
  '        return {"kind": "mixed", "count": 1, "reason": "mixed literal/non-literal parametrize values"}',
  '    if has_nonlit:',
  '        return {"kind": "non-literal", "count": 1, "reason": "non-literal parametrize values"}',
  '    return {"kind": "expandable", "count": len(argvalues.elts)}',
  'def param_names(fn, in_class):',
  '    args = fn.args.args',
  '    names = [a.arg for a in args]',
  '    if in_class and names and names[0] in ("self", "cls"):',
  '        names = names[1:]',
  '    return names',
  'def compute_cases(fn, in_class):',
  '    param_decos = [d for d in getattr(fn, "decorator_list", []) if (getattr(d.func if isinstance(d, ast.Call) else d, "id", None) or getattr(d.func if isinstance(d, ast.Call) else d, "attr", None)) == "parametrize"]',
  '    if not param_decos:',
  '        if "given" not in decs(fn) and len(param_names(fn, in_class)) > 0:',
  '            return {"fixtureArgReason": "fixture-provided parametrize arg"}',
  '        return {}',
  '    classes = [classify_parametrize(d) for d in param_decos]',
  '    for c in classes:',
  '        if c["kind"] == "indirect":',
  '            return {"cases": {"count": 1, "reason": "indirect=True parametrize"}}',
  '    for c in classes:',
  '        if c["kind"] in ("non-literal", "mixed"):',
  '            return {"cases": {"count": 1, "reason": c.get("reason", "non-literal parametrize values")}}',
  '    count = 1',
  '    for c in classes:',
  '        count *= c["count"]',
  '    return {"cases": {"count": count}}',
  'raw = open(sys.argv[1], "rb").read()',
  'src = raw.decode("utf-8", "replace")',
  'tree = ast.parse(raw, sys.argv[1])',
  'ctx = collect_file_defs(tree)',
  'tests = []',
  'def is_test(n):',
  '    return isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) and n.name.startswith("test_")',
  '# WP3 task 6 (R1/R2): recognized state-modifier decorators (exact dotted form)',
  'STATE_FORMS = {"pytest.mark.skip": "unconditional-skip", "unittest.skip": "unconditional-skip", "pytest.mark.xfail": "xfail", "unittest.expectedFailure": "xfail", "pytest.mark.skipif": "conditional", "unittest.skipIf": "conditional"}',
  'def dotted_decorator_name(d):',
  '    cur = d.func if isinstance(d, ast.Call) else d',
  '    parts = []',
  '    while isinstance(cur, ast.Attribute):',
  '        parts.append(cur.attr)',
  '        cur = cur.value',
  '    if not isinstance(cur, ast.Name):',
  '        return None',
  '    parts.append(cur.id)',
  '    return ".".join(reversed(parts))',
  'def classify_decl_state(node):',
  '    for d in getattr(node, "decorator_list", []):',
  '        name = dotted_decorator_name(d)',
  '        if name not in STATE_FORMS:',
  '            continue',
  '        base = {"condition_evaluable": False, "framework_form": name, "availability": "KNOWN"}',
  '        kind = STATE_FORMS[name]',
  '        if kind == "conditional":',
  '            st = dict(base, classification="conditional-uncertain")',
  '            if isinstance(d, ast.Call) and len(d.args) >= 1:',
  '                seg = ast.get_source_segment(src, d.args[0])',
  '                if seg is not None:',
  '                    st["condition"] = seg',
  '            return st',
  '        return dict(base, classification=kind)',
  '    return None',
  'def mk_test(s, in_class, framework):',
  '    t = {"name": s.name, "line": s.lineno, "end": getattr(s, "end_lineno", None) or s.lineno, "given": "given" in decs(s), "asserts": count_asserts(s, ctx), "framework": framework}',
  '    extra = compute_cases(s, in_class)',
  '    if "cases" in extra: t["cases"] = extra["cases"]',
  '    if "fixtureArgReason" in extra: t["fixtureArgReason"] = extra["fixtureArgReason"]',
  '    st = classify_decl_state(s)',
  '    if st is not None: t["declarationState"] = st',
  '    return t',
  'for node in tree.body:',
  '    if isinstance(node, ast.ClassDef) and node.name.startswith("Test"):',
  '        tests += [mk_test(s, True, "unittest") for s in node.body if is_test(s)]',
  '    if is_test(node):',
  '        tests.append(mk_test(node, False, "unittest" if has_self_assert(node) else "pytest"))',
  'print(json.dumps({"tests": tests, "totalAsserts": sum(t["asserts"]["total"] for t in tests)}))',
].join('\n');

/** Substrate probe seam: which native module name resolves for `require`.
 * Production default = real `require`. The substrate fallback/unsupported tests
 * inject a probe here instead of jest.mock('tree-sitter'): under jest's
 * runInBand single process, jest.mock leaks the throwing module factory into
 * every later suite (verified flake diagnosis 2026-11-12: mocked require
 * returned a half-built stub whose nodes lack `children`, corrupting unrelated
 * suites ~1/3 of full runs). No cross-suite state remains with this seam. */
export interface SubstrateProbe {
  /** Resolves a native module by id; throw = substrate unavailable. */
  require(id: string): unknown;
  /** Override the fallback interpreter binary name; undefined = 'python3'. */
  python3?: string;
}

const realRequire = createRequire(__filename);

function productionRequire(id: string): unknown {
  // createRequire bypasses the jest module-registry: jest instrumented the
  // transpiled plain require, so a leaked jest.mock factory from another suite
  // could still intercept it (C5 flake, verified 2026-11-12).
  return realRequire(id);
}

/** Load tree-sitter lazily; returns null when the optional deps are absent/broken. */
const PRODUCTION_PROBE: SubstrateProbe = { require: productionRequire };

/**
 * The pristine `Tree.prototype.rootNode` getter descriptor, cached at module
 * scope. This is a DESCRIPTOR cache, not a parser cache: nothing here keeps a
 * parser alive between runs.
 *
 * node-tree-sitter #181 (the "jest race"): `tree-sitter/index.js` installs a
 * JS getter for `Tree.prototype.rootNode` at MODULE EVALUATION time and keeps
 * the property's previous value in a closure. A SECOND evaluation of that
 * module in the same process therefore captures the FIRST evaluation's
 * getter — and the destructuring that captures it INVOKES it with
 * `this = Tree.prototype` (not a tree instance), so the capture resolves to
 * `undefined`. The getter installed by that second evaluation then returns
 * `undefined` for EVERY tree in the process: the native parse "succeeds" with
 * no root at all.
 *
 * The FIRST evaluation's getter is still functional (it delegates to the
 * native accessor it captured), so re-installing its descriptor restores a
 * working `rootNode`.
 */
let nativeRootNodeDescriptor: PropertyDescriptor | undefined;

/**
 * Holder key for the shared copy of that descriptor.
 *
 * The descriptor is ALSO parked on the binding's own `Tree` class, because a
 * module-scope variable alone CANNOT survive the failure it repairs: jest
 * gives every test file a fresh module registry, so the collector module is
 * re-evaluated per file and the module-scope cache starts EMPTY again in the
 * second file of a worker — exactly the file that inherits the poisoned
 * prototype. The native `Tree` class IS shared across those registries (the
 * addon is loaded once per process), so a descriptor parked on it outlives
 * the registry reset and can still repair the next file.
 */
const PRISTINE_ROOT_NODE_HOLDER = '__checktestPristineRootNode';

/**
 * Re-install the pristine `rootNode` getter when a later module evaluation
 * replaced it, so a poisoned prototype cannot break every later parse.
 *
 * Degrades to today's behaviour when the binding exposes no get-descriptor:
 * the re-install is skipped and the plain parse path is kept.
 *
 * @param treeSitter the tree-sitter module object (its `Tree` class carries
 *   the prototype the getter lives on)
 * @param tree a real tree, used ONCE to tell a working getter from the
 *   poisoned one (the poisoned getter answers `undefined` for every tree)
 */
function restorePristineRootNode(treeSitter: unknown, tree: object): void {
  try {
    const Tree = (treeSitter as TreeSitterModule).Tree;
    if (Tree === undefined || Tree.prototype === undefined) return;
    const proto: object = Tree.prototype;
    const holder = Tree as unknown as Record<string, unknown>;
    const current = Object.getOwnPropertyDescriptor(proto, 'rootNode');
    if (current === undefined || typeof current.get !== 'function') return;
    // The cached descriptor: module scope first, then the shared holder.
    const cached = nativeRootNodeDescriptor ?? (holder[PRISTINE_ROOT_NODE_HOLDER] as PropertyDescriptor | undefined);
    if (cached === undefined) {
      // Cache ONLY a getter that demonstrably yields a node for a real tree:
      // the poisoned getter answers undefined for EVERY tree, so caching it
      // would preserve the bug instead of repairing it.
      const probe = current.get.call(tree) as StNode | undefined;
      if (probe !== undefined && probe !== null && typeof probe.type === 'string') {
        nativeRootNodeDescriptor = current;
        holder[PRISTINE_ROOT_NODE_HOLDER] = current;
      }
      return;
    }
    nativeRootNodeDescriptor = cached;
    if (current.get !== cached.get) {
      Object.defineProperty(proto, 'rootNode', cached);
    }
  } catch {
    // A binding without a usable get-descriptor degrades to today's behaviour.
  }
}

/**
 * Load tree-sitter lazily; returns null when the optional deps are absent/broken.
 *
 * The returned lambda carries the upstream-bug workaround: the binding can
 * hand back an undefined `rootNode` for a parse that actually succeeded
 * (node-tree-sitter #181, unfixed in 0.22.4/0.25.1 — the "jest race" seen
 * under the test runner). One retry with a FRESH parser clears the stale
 * state; if that still yields no root the lambda throws and collectAnalysis'
 * catch routes the file to the earned python3-ast fallback.
 */
function loadNativeParser(probe: SubstrateProbe = PRODUCTION_PROBE): ((src: string) => StNode) | null {
  try {
    // ONE require, module identity kept: the module object carries the `Tree`
    // class the #181 repair needs (the parser IS the module's own export).
    const treeSitter = probe.require('tree-sitter') as TreeSitterModule;
    const Parser = (treeSitter.Parser ?? treeSitter) as unknown as new () => {
      setLanguage(lang: unknown): void;
      parse(src: string): { rootNode: StNode | undefined };
    };
    const Python = probe.require('tree-sitter-python');
    const parser = new Parser();
    parser.setLanguage(Python);
    return (src: string) => {
      const tree = parser.parse(src);
      // node-tree-sitter #181: a later module evaluation of the binding can
      // replace the prototype's rootNode getter with one that answers
      // undefined for EVERY tree. Repair the prototype BEFORE the root is
      // read, so the poisoned state never reaches the walk.
      restorePristineRootNode(treeSitter, tree);
      const root = tree.rootNode;
      if (root !== undefined) return root;
      // node-tree-sitter #181: the rootNode getter can return undefined even
      // though the parse succeeded. A FRESH parser holds no stale state, so
      // retry ONCE with it before giving up.
      const fresh = new Parser();
      fresh.setLanguage(Python);
      const retriedTree = fresh.parse(src);
      restorePristineRootNode(treeSitter, retriedTree);
      const retried = retriedTree.rootNode;
      if (retried === undefined) {
        throw new Error('tree-sitter returned undefined rootNode (upstream node-tree-sitter #181 jest race)');
      }
      return retried;
    };
  } catch {
    return null;
  }
}

function parseWithPythonAst(filePath: string, probe: SubstrateProbe): ParsedPython {
  const stdout = execFileSync(
    probe.python3 ?? 'python3',
    ['-c', AST_SCRIPT, filePath, [...ASSERTION_METHODS].join(',')],
    {
      encoding: 'utf8',
      // The child's stderr is PIPED, never inherited: a failing fallback (a
      // SyntaxError on a non-Python file, say) must not pollute the process
      // stderr — stderr carries USAGE and CRASH only (src/cli.ts).
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  const parsed = JSON.parse(stdout) as ParsedPython;
  return { ...parsed, fallbackSubstrate: true };
}

/* ------------------------------------------------------------------ *
 * tree-sitter walk — same ParsedPython shape as the fallback
 * ------------------------------------------------------------------ */

function isTestFunction(node: StNode): boolean {
  if (node.type !== 'function_definition') return false;
  const name = node.childForFieldName('name');
  return name !== null && name.text.startsWith('test_');
}

// Decorator call-name extraction, mirroring the fallback decs() name logic (:127-135):
// the callee's id/attr tail only — comment prose inside argument lists never counts.
function decoratorCallee(decorator: StNode): StNode | null {
  const call = (decorator.children ?? []).find((child) => child.type === 'call');
  return call
    ? call.childForFieldName('function')
    : ((decorator.children ?? []).find((child) => child.type === 'identifier' || child.type === 'attribute') ?? null);
}

function decoratorName(decorator: StNode): string | undefined {
  const callee = decoratorCallee(decorator);
  if (callee === null || callee === undefined) return undefined;
  if (callee.type === 'identifier') return callee.text;
  if (callee.type === 'attribute') {
    const attr = callee.childForFieldName('attribute');
    return attr === null ? undefined : attr.text;
  }
  return undefined;
}

// WP3 task 6 (R1/R2) — full dotted decorator callee name (`pytest.mark.skipif`),
// mirroring the fallback dotted_decorator_name(): exact-form match only.
function decoratorDottedName(decorator: StNode): string | undefined {
  const callee = decoratorCallee(decorator);
  if (callee === null || callee === undefined) return undefined;
  if (callee.type === 'identifier' || callee.type === 'attribute') return callee.text;
  return undefined;
}

// WP3 task 6 (R1/R2) — present-only state from the first recognized decorator.
function pythonDeclarationState(decorators: StNode[]): DeclarationState | undefined {
  for (const decorator of decorators) {
    const form = decoratorDottedName(decorator);
    if (form === undefined) continue;
    const call = callNodeFromDecorator(decorator);
    let condition: string | undefined;
    if (call !== null && (form === 'pytest.mark.skipif' || form === 'unittest.skipIf')) {
      const first = callArgs(call)[0];
      // Outer parens are not part of the Python AST segment (parity with fallback).
      if (first !== undefined && first.type !== 'keyword_argument') condition = unwrapParens(first).text;
    }
    const state = classifyPythonDeclarationState(form, condition);
    if (state !== undefined) return state;
  }
  return undefined;
}

function decoratedWithGiven(node: StNode): boolean {
  // tree-sitter: @given(...) sits inside a decorated_definition wrapping the function.
  const parent = (node as StNode & { parent?: StNode }).parent;
  if (parent === undefined || parent === null) return false;
  if (parent.type !== 'decorated_definition') return false;
  return (parent.children ?? []).some((child) => child.type === 'decorator' && decoratorName(child) === 'given');
}

/** AD-2 C5: collect decorator nodes on a function (decorated_definition wrapper). */
function decoratorNodes(node: StNode): StNode[] {
  const parent = (node as StNode & { parent?: StNode }).parent;
  if (parent !== undefined && parent !== null && parent.type === 'decorated_definition') {
    return (parent.children ?? []).filter((child) => child.type === 'decorator');
  }
  return (node.children ?? []).filter((child) => child.type === 'decorator');
}

function callNodeFromDecorator(decorator: StNode): StNode | null {
  return (decorator.children ?? []).find((child) => child.type === 'call') ?? null;
}

function callArgs(call: StNode): StNode[] {
  const argsNode = call.childForFieldName('arguments') ?? (call.children ?? []).find((c) => c.type === 'argument_list');
  if (argsNode === null || argsNode === undefined) return [];
  return (argsNode.children ?? []).filter(
    (c) => c.type !== '(' && c.type !== ')' && c.type !== ',' && c.type !== 'comment',
  );
}

const LITERAL_CONSTANT_TYPES = new Set(['string', 'concatenated_string', 'integer', 'float', 'true', 'false', 'none']);
const BOOL_NONE_IDENTIFIERS = new Set(['None', 'True', 'False']);

function isLiteralConstant(node: StNode): boolean {
  if (LITERAL_CONSTANT_TYPES.has(node.type)) return true;
  // tree-sitter-python may represent None/True/False as identifiers in some grammars
  if (node.type === 'identifier') return BOOL_NONE_IDENTIFIERS.has(node.text);
  if (node.type !== 'unary_operator') return false;
  // negative/positive numbers: unary_operator with -/+ and literal child
  const hasSign = (node.children ?? []).some((c) => c.type === '-' || c.type === '+');
  if (!hasSign) return false;
  const arg = (node.children ?? []).find((c) => c.type !== '-' && c.type !== '+' && c.type !== 'comment');
  return arg !== undefined && isLiteralConstant(arg);
}

/** P3-26: simple literal arithmetic operators supported for parametrize expansion. */
const ARITH_OPERATORS = new Set(['+', '-', '*', '/']);

/** P3-26: check if a node is a non-string literal operand for arithmetic (matches Python's is_arithmetic_operand). */
function isNumericLiteral(node: StNode): boolean {
  if (
    node.type === 'integer' ||
    node.type === 'float' ||
    node.type === 'true' ||
    node.type === 'false' ||
    node.type === 'none'
  ) {
    return true;
  }
  if (node.type === 'identifier') return BOOL_NONE_IDENTIFIERS.has(node.text);
  if (node.type !== 'unary_operator') return false;
  // negative/positive numbers: unary_operator with -/+ and literal child
  const hasSign = (node.children ?? []).some((c) => c.type === '-' || c.type === '+');
  if (!hasSign) return false;
  const arg = (node.children ?? []).find((c) => c.type !== '-' && c.type !== '+' && c.type !== 'comment');
  return arg !== undefined && isNumericLiteral(arg);
}

/** P3-26: unwrap parenthesized expressions (recursively) to get the inner expression. */
function unwrapParens(node: StNode): StNode {
  let current = node;
  while (current.type === 'parenthesized_expression') {
    // tree-sitter-python exposes the inner expression as the single named child;
    // StNode is minimal so access namedChild defensively with a children fallback.
    const named = (current as unknown as { namedChild?: (i: number) => StNode | null }).namedChild?.(0);
    const inner = named ?? (current.children ?? []).slice(1, -1)[0];
    if (inner === undefined || inner === null) break;
    current = inner;
  }
  return current;
}

/** P3-26: check if a node is "arithmetic-able" - either a numeric literal or an arithmetic expression. */
function isArithmeticOperand(node: StNode): boolean {
  const unwrapped = unwrapParens(node);
  // Either it's a numeric literal (int, float, None, True, False, unary of those)
  if (isNumericLiteral(unwrapped)) return true;
  // Or it's an arithmetic expression we can evaluate
  if (isLiteralArithmetic(unwrapped)) return true;
  return false;
}

/** P3-26: check if a binary operator node represents simple literal arithmetic (+, -, *, / of numerics). */
function isLiteralArithmetic(node: StNode): boolean {
  const inner = unwrapParens(node);
  if (inner.type !== 'binary_operator') return false;
  const children = inner.children ?? [];
  const opIdx = children.findIndex((c) => c.type === '+' || c.type === '-' || c.type === '*' || c.type === '/');
  if (opIdx < 0) return false;
  // Check both operands are arithmetic-able (numeric literal or arithmetic expression)
  const left = children[opIdx - 1]!;
  const right = children[opIdx + 1]!;
  return isArithmeticOperand(left) && isArithmeticOperand(right);
}

function isLiteralElement(node: StNode): boolean {
  if (isLiteralConstant(node)) return true;
  // P3-26: simple literal arithmetic (+, -, *, / of numeric literals)
  if (isLiteralArithmetic(node)) return true;
  if (node.type === 'tuple' || node.type === 'list') {
    const items = (node.children ?? []).filter(
      (c) => c.type !== '(' && c.type !== ')' && c.type !== '[' && c.type !== ']' && c.type !== ',',
    );
    return items.length > 0 ? items.every(isLiteralElement) : true;
  }
  return false;
}

function listElements(node: StNode): StNode[] | null {
  if (node.type !== 'list') return null;
  return (node.children ?? []).filter(
    (c) => c.type !== '[' && c.type !== ']' && c.type !== ',' && c.type !== 'comment',
  );
}

const PARAM_NAME_FIELD_TYPES = new Set(['default_parameter', 'typed_parameter', 'typed_default_parameter']);
const PARAM_SPLAT_TYPES = new Set(['list_splat_pattern', 'dictionary_splat_pattern']);

function paramNameFromChild(child: StNode): string | undefined {
  if (child.type === 'identifier') return child.text;
  if (PARAM_NAME_FIELD_TYPES.has(child.type)) {
    return (child.childForFieldName('name') ?? (child.children ?? []).find((c) => c.type === 'identifier'))?.text;
  }
  if (PARAM_SPLAT_TYPES.has(child.type)) {
    return (child.children ?? []).find((c) => c.type === 'identifier')?.text;
  }
  return undefined;
}

function extractParamNames(node: StNode): string[] {
  const params = node.childForFieldName('parameters') ?? (node.children ?? []).find((c) => c.type === 'parameters');
  if (params === null || params === undefined) return [];
  const names: string[] = [];
  for (const child of params.children ?? []) {
    const name = paramNameFromChild(child);
    if (name !== undefined) names.push(name);
  }
  return names;
}

interface ParametrizeClassification {
  kind: 'expandable' | 'non-literal' | 'indirect' | 'mixed';
  count: number;
  reason?: string;
}

function keywordArgValue(arg: StNode): StNode | undefined {
  const kids = (arg.children ?? []).filter((c) => c.type !== 'comment');
  const eqIdx = kids.findIndex((c) => c.type === '=');
  if (eqIdx >= 0) return kids[eqIdx + 1];
  return arg.childForFieldName('value') ?? kids.filter((c) => c.type !== 'identifier' && c.type !== '=').pop();
}

function isIndirectFlagTrue(arg: StNode): boolean {
  const key = arg.childForFieldName('name') ?? (arg.children ?? []).find((c) => c.type === 'identifier');
  if (!key || key.text !== 'indirect') return false;
  const vNode = keywordArgValue(arg);
  if (vNode === undefined) return true; // C5 §2: non-literal/unresolvable => INDIRECT
  if (vNode.type === 'true' || (vNode.type === 'identifier' && vNode.text === 'True')) return true;
  if (vNode.type === 'false' || (vNode.type === 'identifier' && vNode.text === 'False')) return false;
  return true; // C5 §2: indirect=<non-literal> => INDIRECT
}

function splitParametrizeArgs(args: StNode[]): { positional: StNode[]; indirect: boolean } {
  const positional: StNode[] = [];
  let indirect = false;
  for (const arg of args) {
    if (arg.type !== 'keyword_argument') {
      positional.push(arg);
      continue;
    }
    if (isIndirectFlagTrue(arg)) indirect = true;
  }
  return { positional, indirect };
}

function isValidArgnames(node: StNode): boolean {
  if (node.type === 'string' || node.type === 'concatenated_string') return true;
  if (node.type !== 'list') return false;
  return (listElements(node) ?? []).every((e) => e.type === 'string' || e.type === 'concatenated_string');
}

// C5 §2 decision table for argvalues classification (total function over element kinds).
const ARGVALUES_CLASSIFIERS: Array<{
  when: (hasLiteral: boolean, hasNonLiteral: boolean) => boolean;
  result: (count: number) => ParametrizeClassification;
}> = [
  {
    when: (hasLiteral, hasNonLiteral) => hasNonLiteral && hasLiteral,
    result: () => ({ kind: 'mixed', count: 1, reason: MIXED_PARAMETRIZE }),
  },
  {
    when: (_hasLiteral, hasNonLiteral) => hasNonLiteral,
    result: () => ({ kind: 'non-literal', count: 1, reason: NON_LITERAL_PARAMETRIZE }),
  },
  {
    when: () => true,
    result: (count) => ({ kind: 'expandable', count }),
  },
];

function classifyArgvalues(argvalues: StNode | undefined): ParametrizeClassification {
  if (argvalues === undefined) return { kind: 'non-literal', count: 1, reason: NON_LITERAL_PARAMETRIZE };
  const elements = listElements(argvalues);
  if (elements === null) return { kind: 'non-literal', count: 1, reason: NON_LITERAL_PARAMETRIZE };
  let hasLiteral = false;
  let hasNonLiteral = false;
  for (const el of elements) {
    if (isLiteralElement(el)) hasLiteral = true;
    else hasNonLiteral = true;
  }
  const classifier = ARGVALUES_CLASSIFIERS.find((c) => c.when(hasLiteral, hasNonLiteral));
  return (classifier ?? ARGVALUES_CLASSIFIERS[ARGVALUES_CLASSIFIERS.length - 1]).result(elements.length);
}

function classifyParametrizeDecorator(call: StNode): ParametrizeClassification {
  const { positional, indirect } = splitParametrizeArgs(callArgs(call));
  if (indirect) return { kind: 'indirect', count: 1, reason: INDIRECT_PARAMETRIZE };

  // C5 §2: arg1 (argnames) non-literal => NON-LITERAL
  const argnames = positional[0];
  if (argnames !== undefined && !isValidArgnames(argnames)) {
    return { kind: 'non-literal', count: 1, reason: NON_LITERAL_PARAMETRIZE };
  }

  return classifyArgvalues(positional[1]);
}

function computeCasesForTest(
  node: StNode,
  inClass: boolean,
): { cases?: PythonTest['cases']; fixtureArgReason?: string } {
  const decos = decoratorNodes(node);
  const paramDecos = decos.filter((d) => decoratorName(d) === 'parametrize');
  if (paramDecos.length === 0) {
    // C5 §2 row 62: plain def with fixture-provided param, no conftest.
    // @given supplies args via hypothesis, not pytest fixtures — do not flag.
    const hasGiven = decos.some((d) => decoratorName(d) === 'given');
    if (!hasGiven) {
      const names = extractParamNames(node).filter((n) => !(inClass && n === 'self') && n !== 'cls');
      if (names.length > 0) {
        return { fixtureArgReason: FIXTURE_ARG_PARAMETRIZE };
      }
    }
    return {};
  }

  const classifications: ParametrizeClassification[] = [];
  for (const deco of paramDecos) {
    const call = callNodeFromDecorator(deco);
    if (call === null) {
      classifications.push({ kind: 'non-literal', count: 1, reason: NON_LITERAL_PARAMETRIZE });
      continue;
    }
    classifications.push(classifyParametrizeDecorator(call));
  }

  // Any indirect => INDIRECT (whole declaration)
  const indirect = classifications.find((c) => c.kind === 'indirect');
  if (indirect) {
    return { cases: { count: 1, reason: INDIRECT_PARAMETRIZE } };
  }
  // Any non-literal or mixed => whole-declaration NON-LITERAL (C5 §2)
  const nonLit = classifications.find((c) => c.kind === 'non-literal' || c.kind === 'mixed');
  if (nonLit) {
    return { cases: { count: 1, reason: nonLit.reason ?? NON_LITERAL_PARAMETRIZE } };
  }
  // All expandable: cartesian product
  const count = classifications.reduce((acc, c) => acc * c.count, 1);
  return { cases: { count } };
}

/** Node types that make any contained assertion non-straight-line (D10). */
const PYTHON_NESTED_DEF_TYPES: ReadonlySet<string> = new Set(['function_definition', 'class_definition', 'lambda']);
const PYTHON_BRANCH_TYPES: ReadonlySet<string> = new Set([
  'if_statement',
  'elif_clause',
  'else_clause',
  'for_statement',
  'while_statement',
  'try_statement',
  'except_clause',
  'finally_clause',
  'match_statement',
  'case_clause',
  'conditional_expression',
  'list_comprehension',
  'set_comprehension',
  'dictionary_comprehension',
  'generator_expression',
]);

/** Plan D (task 6) — loop forms D1 recognises (subset of PYTHON_BRANCH_TYPES). */
const PYTHON_LOOP_TYPES: ReadonlySet<string> = new Set(['for_statement', 'while_statement']);

/** Plan D (task 4/6) — map a candidate loop form to its `for`/`while` name. */
function pythonLoopFormName(nodeType: string): string {
  return nodeType === 'while_statement' ? 'while' : 'for';
}

/**
 * Plan D (task 6) — D1 loop-candidate proof for a `for`/`while` node, or null
 * when the trip count is not statically provable (unknown/empty iterable,
 * `while(True)`). Candidate-only per Q1 — never sets `established`.
 */
function pythonLoopProof(node: StNode): { loop_form: string; proof: string } | null {
  if (node.type === 'for_statement') {
    const iterable = node.childForFieldName('right');
    if (iterable === null) {
      return null;
    }
    const count = pythonLiteralElementCount(iterable);
    if (['list', 'tuple', 'set', 'dictionary'].includes(iterable.type) && count > 0) {
      const name = iterable.type === 'dictionary' ? 'dict' : iterable.type;
      return {
        loop_form: 'for',
        proof: `non-empty ${name} literal (${count} element(s))`,
      };
    }
    return null;
  }
  if (node.type === 'while_statement') {
    const condition = node.childForFieldName('condition');
    const bound = condition === null ? null : firstPositiveInteger(condition);
    if (bound !== null) {
      return { loop_form: 'while', proof: `literal bound (${bound})` };
    }
    return null;
  }
  return null;
}

/** Non-punctuation punctuation tokens of a collection literal (StNode has no named-child API). */
const PYTHON_LITERAL_PUNCTUATION: ReadonlySet<string> = new Set([',', '[', ']', '(', ')', '{', '}', ':']);

/**
 * Plan D (task 6) — element count of a collection literal: children minus the
 * bracket/comma/colon tokens (`[1, 2, 3]` → 3, `{k: v}` → 1). `StNode` exposes
 * only `childCount`/`child(i)`, so punctuation is filtered by type.
 */
function pythonLiteralElementCount(collection: StNode): number {
  let count = 0;
  for (let i = 0; i < collection.childCount; i += 1) {
    const child = collection.child(i);
    if (child !== null && !PYTHON_LITERAL_PUNCTUATION.has(child.type)) {
      count += 1;
    }
  }
  return count;
}

/** A positive integer literal node's value, or null. */
function positiveIntegerLiteral(node: StNode): number | null {
  if (node.type !== 'integer') {
    return null;
  }
  const value = Number(node.text);
  return Number.isInteger(value) && value > 0 ? value : null;
}

/** First positive integer literal in a subtree (`while i < 3` → 3). */
function firstPositiveInteger(node: StNode): number | null {
  const direct = positiveIntegerLiteral(node);
  if (direct !== null) {
    return direct;
  }
  for (let i = 0; i < node.childCount; i += 1) {
    const child = node.child(i);
    if (child === null) {
      continue;
    }
    const found = firstPositiveInteger(child);
    if (found !== null) {
      return found;
    }
  }
  return null;
}

/**
 * Plan D (task 6) — a loop body whose contained assertion is not guaranteed to
 * execute stays unestablished: any control transfer (break/continue/return/
 * raise) or a nested function/lambda/class disqualifies the loop.
 */
function pythonLoopBodyDisqualifies(loop: StNode): boolean {
  let found = false;
  const walk = (node: StNode): void => {
    if (found) {
      return;
    }
    if (
      ['break_statement', 'continue_statement', 'return_statement', 'raise_statement'].includes(node.type) ||
      PYTHON_NESTED_DEF_TYPES.has(node.type)
    ) {
      found = true;
      return;
    }
    for (let i = 0; i < node.childCount; i += 1) {
      const child = node.child(i);
      if (child !== null) {
        walk(child);
      }
    }
  };
  walk(loop);
  return found;
}

/* ------------------------------------------------------------------ *
 * Plan D.1 — DIRECT-tier static size recognizers (K1/K2/K3/K4)
 * ------------------------------------------------------------------ */

/** Direct children of a node (anonymous tokens included). */
function nodeChildren(node: StNode): StNode[] {
  const out: StNode[] = [];
  for (let i = 0; i < node.childCount; i += 1) {
    const child = node.child(i);
    if (child !== null) {
      out.push(child);
    }
  }
  return out;
}

/** Whitespace-free source text of a node, for binding-key comparison. */
function pyTextKey(node: StNode): string {
  return node.text.replace(/\s+/g, '');
}

/** Text refers to the binding or a member/subscript of it (or its root reassigned). */
function pyMatchesBinding(text: string, key: string): boolean {
  const t = text.trim();
  return (
    t === key ||
    t.startsWith(`${key}.`) ||
    t.startsWith(`${key}[`) ||
    key.startsWith(`${t}.`) ||
    key.startsWith(`${t}[`)
  );
}

/** Identifier/attribute iterable binding key (`info`, `self.items`); null otherwise. */
function pyStaticKey(node: StNode | null): string | null {
  if (node === null) {
    return null;
  }
  if (node.type === 'identifier') {
    return node.text;
  }
  return node.type === 'attribute' ? pyTextKey(node) : null;
}

/** A recognized strict `len()` size assertion (K3 forms only). */
interface PySizeAssertion {
  binding_key: string;
  size_literal: string;
  size_line: number;
}

/** `left <op> right` decomposition of a `comparison_operator`, or null. */
function pyComparisonParts(cond: StNode): { left: StNode; op: string; right: StNode } | null {
  if (cond.type !== 'comparison_operator') {
    return null;
  }
  const parts = nodeChildren(cond).filter((child) => child.type !== 'comment');
  return parts.length === 3 ? { left: parts[0], op: parts[1].text, right: parts[2] } : null;
}

/** The `len` callee of a call node, or null when the node is not a `len(...)` call. */
function pyLenCallee(node: StNode): StNode | null {
  if (node.type !== 'call') {
    return null;
  }
  const fn = node.childForFieldName('function');
  return fn !== null && fn.type === 'identifier' && fn.text === 'len' ? fn : null;
}

/** The single non-punctuation value of an argument list, or null. */
function pySingleArgument(args: StNode): StNode | null {
  const values = nodeChildren(args).filter((child) => !['(', ')', ','].includes(child.type));
  return values.length === 1 ? values[0] : null;
}

/** The binding key of a `len(<binding>)` call node, or null. */
function pyLenCallKey(node: StNode): string | null {
  if (pyLenCallee(node) === null) {
    return null;
  }
  const args = node.childForFieldName('arguments');
  const value = args === null ? null : pySingleArgument(args);
  return value === null ? null : pyStaticKey(value);
}

/** Integer literal value (0 allowed for the `> 0` form), or null. */
function pyNonNegativeInteger(node: StNode): number | null {
  if (node.type !== 'integer') {
    return null;
  }
  const value = Number(node.text);
  return Number.isInteger(value) && value >= 0 ? value : null;
}

/** The condition expression of an `assert` statement, or null. */
function pyAssertCondition(stmt: StNode): StNode | null {
  if (stmt.type !== 'assert_statement') {
    return null;
  }
  return nodeChildren(stmt).find((child) => child.type !== 'assert' && child.type !== 'comment') ?? null;
}

/** Per-operator strict non-empty bound (K3): only `> 0`, `>= 1`, `== n>0`. */
const PY_LEN_OPERATORS: Readonly<Record<string, (n: number) => boolean>> = {
  '>': (n) => n === 0,
  '>=': (n) => n === 1,
  '==': (n) => n > 0,
};

function pyStrictLenBound(op: string, n: number): boolean {
  const accepts = PY_LEN_OPERATORS[op];
  return accepts !== undefined && accepts(n);
}

function pySizeAssertionFrom(stmt: StNode, parts: { left: StNode; op: string; right: StNode }): PySizeAssertion | null {
  const key = pyLenCallKey(parts.left);
  const n = pyNonNegativeInteger(parts.right);
  if (key === null || n === null || !pyStrictLenBound(parts.op, n)) {
    return null;
  }
  return { binding_key: key, size_literal: `len() ${parts.op} ${n}`, size_line: stmt.startPosition.row + 1 };
}

/**
 * Plan D.1 (K3 strict forms) — `assert len(x) > 0`, `assert len(x) >= 1`,
 * `assert len(x) == n` with n > 0. Truthiness and any other shape return null.
 */
function pySizeAssertion(stmt: StNode): PySizeAssertion | null {
  const condition = pyAssertCondition(stmt);
  if (condition === null) {
    return null;
  }
  const parts = pyComparisonParts(condition);
  return parts === null ? null : pySizeAssertionFrom(stmt, parts);
}

/** Methods that mutate their receiver (K2 disqualifier list). */
const PY_MUTATING_METHODS: ReadonlySet<string> = new Set([
  'append',
  'extend',
  'insert',
  'pop',
  'remove',
  'clear',
  'sort',
  'reverse',
  'update',
  'add',
  'discard',
  'setdefault',
  'popitem',
]);

/** A write to the binding: assignment, augmented assignment, del. */
function pyIsBindingWrite(node: StNode, key: string): boolean {
  if (node.type === 'assignment' || node.type === 'augmented_assignment') {
    const left = node.childForFieldName('left');
    return left !== null && pyMatchesBinding(pyTextKey(left), key);
  }
  if (node.type === 'delete_statement') {
    return nodeChildren(node).some((child) => pyMatchesBinding(pyTextKey(child), key));
  }
  return false;
}

/** The attribute callee of a call node, or null. */
function pyAttributeCallee(node: StNode): StNode | null {
  if (node.type !== 'call') {
    return null;
  }
  const fn = node.childForFieldName('function');
  return fn !== null && fn.type === 'attribute' ? fn : null;
}

/** A mutating method call on the binding/member target. */
function pyIsBindingMutation(node: StNode, key: string): boolean {
  const fn = pyAttributeCallee(node);
  if (fn === null) {
    return false;
  }
  const attr = fn.childForFieldName('attribute');
  const receiver = fn.childForFieldName('object');
  if (attr === null || receiver === null) {
    return false;
  }
  return PY_MUTATING_METHODS.has(attr.text) && pyMatchesBinding(pyTextKey(receiver), key);
}

/** `v = arr` — an alias copy of the binding (K2). */
function pyIsAliasCopy(node: StNode, key: string): boolean {
  if (node.type !== 'assignment') {
    return false;
  }
  const right = node.childForFieldName('right');
  return right !== null && pyTextKey(right) === key;
}

/** One node touching the binding: write, mutating call, or alias copy (K2). */
function pyStatementTouches(node: StNode, key: string): boolean {
  return pyIsBindingWrite(node, key) || pyIsBindingMutation(node, key) || pyIsAliasCopy(node, key);
}

/** True when a statement between the size assertion and the loop touches the binding. */
function pythonStatementDisqualifies(stmt: StNode, key: string): boolean {
  if (pyStatementTouches(stmt, key)) {
    return true;
  }
  return nodeChildren(stmt).some((child) => pythonStatementDisqualifies(child, key));
}

/** The loop's parent-statement list and position, or null. */
function pyLoopPosition(loop: StNode): { key: string; siblings: StNode[]; index: number } | null {
  const key = loop.type === 'for_statement' ? pyStaticKey(loop.childForFieldName('right')) : null;
  const parent = (loop as StNode & { parent?: StNode }).parent;
  if (key === null || parent === undefined) {
    return null;
  }
  const siblings = nodeChildren(parent);
  const index = siblings.findIndex(
    (sibling) => sibling.type === loop.type && sibling.startPosition.row === loop.startPosition.row,
  );
  return index < 0 ? null : { key, siblings, index };
}

/** The nearest preceding matching size assertion, or null when a disqualifier intervenes. */
function pyPrecedingSize(siblings: StNode[], index: number, key: string): PySizeAssertion | null {
  for (let i = index - 1; i >= 0; i -= 1) {
    const size = pySizeAssertion(siblings[i]);
    if (size !== null && size.binding_key === key) {
      return size;
    }
    if (pythonStatementDisqualifies(siblings[i], key)) {
      return null;
    }
  }
  return null;
}

function pyDirectCandidate(
  key: string,
  size: PySizeAssertion,
): { loop_form: string; proof: string; binding_key: string; size_literal: string; size_line: number } {
  return {
    loop_form: 'for',
    proof: `static size assertion on '${key}' (${size.size_literal})`,
    binding_key: size.binding_key,
    size_literal: size.size_literal,
    size_line: size.size_line,
  };
}

/**
 * Plan D.1 (K1/K4) — DIRECT-tier candidate for a `for` over an identifier or
 * attribute, proven non-empty by the nearest preceding straight-line sibling
 * `len()` assertion (same block) with no intervening write/alias/mutating call
 * (K2). Size assertions inside the loop body never reach here. Null otherwise.
 *
 * shortcut: parent siblings are located by start row (StNode exposes no parent
 * pointer/identity guarantee), matching tree-sitter-parent usage elsewhere.
 */
function pythonStaticSizeCandidate(loop: StNode): {
  loop_form: string;
  proof: string;
  binding_key: string;
  size_literal: string;
  size_line: number;
} | null {
  const position = pyLoopPosition(loop);
  if (position === null) {
    return null;
  }
  const size = pyPrecedingSize(position.siblings, position.index, position.key);
  return size === null ? null : pyDirectCandidate(position.key, size);
}

/** Plan D (task 4) — map a reason category to its collector reason string. */
function unestablishedReason(category: UnestablishedCategory): string {
  if (category === 'callback') {
    return REASON_CALLBACK;
  }
  if (category === 'loop') {
    return REASON_LOOP_CANDIDATE;
  }
  return REASON_NESTED_BLOCK;
}

interface FileCallContext {
  helperNames: ReadonlySet<string>;
  definedNames: ReadonlySet<string>;
  /** P2-17: same-file helper name -> its direct assert nodes (body resolution). */
  helperBodyAsserts: ReadonlyMap<string, readonly StNode[]>;
}

function isDirectAssertionNode(n: StNode): boolean {
  if (n.type === 'assert_statement') return true;
  if (n.type !== 'call') return false;
  const fn = n.childForFieldName('function');
  const attr = fn !== null && fn.type === 'attribute' ? fn.childForFieldName('attribute') : null;
  if (attr === null) return false;
  if (ASSERTION_METHODS.has(attr.text)) return true;
  if (attr.text === 'raises') {
    const receiver = fn!.childForFieldName('object');
    return receiver !== null && receiver.type === 'identifier' && receiver.text === 'pytest';
  }
  return false;
}

function bodyHasDirectAssert(node: StNode): boolean {
  if (isDirectAssertionNode(node)) return true;
  if (node.type === 'string' || node.type === 'concatenated_string') return false;
  for (let i = 0; i < node.childCount; i += 1) {
    const child = node.child(i);
    if (child !== null && bodyHasDirectAssert(child)) return true;
  }
  return false;
}

function collectBoundImportNames(node: StNode, out: Set<string>): void {
  // Conservative: collect identifier texts in import nodes (false-negative-safe for unresolved detection).
  if (node.type === 'identifier') {
    out.add(node.text);
    return;
  }
  if (node.type === 'string' || node.type === 'concatenated_string') return;
  for (let i = 0; i < node.childCount; i += 1) {
    const child = node.child(i);
    if (child !== null) collectBoundImportNames(child, out);
  }
}

function collectDirectAssertNodes(node: StNode): StNode[] {
  // P2-17: direct assert-form nodes in a helper's body subtree (string nodes
  // skipped; traversal mirrors bodyHasDirectAssert).
  const out: StNode[] = [];
  const visit = (n: StNode): void => {
    if (n.type === 'string' || n.type === 'concatenated_string') return;
    if (isDirectAssertionNode(n)) out.push(n);
    for (let i = 0; i < n.childCount; i += 1) {
      const child = n.child(i);
      if (child !== null) visit(child);
    }
  };
  visit(node);
  return out;
}

function collectFileDefs(root: StNode): FileCallContext {
  const helperNames = new Set<string>();
  const definedNames = new Set<string>();
  const helperBodyAsserts = new Map<string, StNode[]>();
  const visit = (n: StNode): void => {
    if (n.type === 'function_definition') {
      const nameNode = n.childForFieldName('name');
      if (nameNode !== null) {
        definedNames.add(nameNode.text);
        const body = n.childForFieldName('body') ?? n;
        if (bodyHasDirectAssert(body)) {
          helperNames.add(nameNode.text);
          helperBodyAsserts.set(nameNode.text, collectDirectAssertNodes(body));
        }
      }
      for (const p of extractParamNames(n)) definedNames.add(p);
    } else if (n.type === 'class_definition') {
      const nameNode = n.childForFieldName('name');
      if (nameNode !== null) definedNames.add(nameNode.text);
    } else if (n.type === 'import_statement' || n.type === 'import_from_statement') {
      collectBoundImportNames(n, definedNames);
    }
    if (n.type === 'string' || n.type === 'concatenated_string') return;
    for (let i = 0; i < n.childCount; i += 1) {
      const child = n.child(i);
      if (child !== null) visit(child);
    }
  };
  visit(root);
  return { helperNames, definedNames, helperBodyAsserts };
}

function collectPatternIdentifiers(node: StNode, out: Set<string>): void {
  if (node.type === 'identifier') {
    out.add(node.text);
    return;
  }
  if (node.type === 'string' || node.type === 'concatenated_string') return;
  for (let i = 0; i < node.childCount; i += 1) {
    const child = node.child(i);
    if (child !== null) collectPatternIdentifiers(child, out);
  }
}

type LocalNameHandler = (node: StNode, out: Set<string>) => void;

const addFieldIdentifiers =
  (field: string): LocalNameHandler =>
  (node, out) => {
    const target = node.childForFieldName(field);
    if (target !== null) collectPatternIdentifiers(target, out);
  };

const addNameField = (): LocalNameHandler => (node, out) => {
  const name = node.childForFieldName('name');
  if (name !== null) out.add(name.text);
};

const addAsPatternAlias: LocalNameHandler = (node, out) => {
  const alias = node.childForFieldName('alias') ?? (node.children ?? []).filter((c) => c.type === 'identifier').pop();
  if (alias !== undefined && alias.type === 'identifier') out.add(alias.text);
};

const LOCAL_NAME_HANDLERS: Readonly<Record<string, LocalNameHandler>> = {
  assignment: addFieldIdentifiers('left'),
  augmented_assignment: addFieldIdentifiers('left'),
  named_expression: (node, out) => {
    const name = node.childForFieldName('name');
    if (name !== null && name.type === 'identifier') out.add(name.text);
  },
  for_statement: addFieldIdentifiers('left'),
  for_in_clause: addFieldIdentifiers('left'),
  as_pattern: addAsPatternAlias,
  as_pattern_target: addAsPatternAlias,
  except_clause: (node, out) => {
    const name = node.childForFieldName('name') ?? (node.children ?? []).find((c) => c.type === 'identifier');
    if (name !== undefined) out.add(name.text);
  },
  function_definition: addNameField(),
  class_definition: addNameField(),
  import_statement: collectBoundImportNames,
  import_from_statement: collectBoundImportNames,
};

function collectLocalNames(node: StNode, out: Set<string>): void {
  LOCAL_NAME_HANDLERS[node.type]?.(node, out);
  if (node.type === 'string' || node.type === 'concatenated_string') return;
  for (let i = 0; i < node.childCount; i += 1) {
    const child = node.child(i);
    if (child !== null) collectLocalNames(child, out);
  }
}

function unresolvedCallReasonForName(
  name: string,
  ctx: FileCallContext,
  localNames: ReadonlySet<string>,
): string | undefined {
  if (ctx.definedNames.has(name)) return undefined;
  if (localNames.has(name)) return undefined;
  if (PYTHON_BUILTINS.has(name)) return undefined;
  return UNRESOLVED_CALL_REASON;
}

/**
 * CT-EXC-001 — classify exception specificity for pytest.raises and assertRaises.
 *
 * R6 classification:
 *   - omitted → no argument to raises/assertRaises
 *   - base-class → Exception/BaseException (or Error for pytest.raises)
 *   - specific-subclass → a specific exception class like ValueError
 *   - dynamic → a variable/identifier (not a literal class reference)
 */
function classifyPythonExceptionSpecificity(
  n: StNode,
  form: 'pytest.raises' | 'assertRaises',
  localNames: ReadonlySet<string>,
): ExceptionSpecificity | undefined {
  // Get the arguments of the call
  const args = n.childForFieldName('arguments');
  if (args === null) return undefined;

  // Get the first argument (exception class) — callArgs filters the anonymous
  // '(' / ')' / ',' punctuation tokens that argument_list exposes as children.
  const firstArg = callArgs(n)[0] ?? null;
  if (firstArg === null) {
    // No argument → omitted
    return {
      form,
      expected: 'omitted',
      is_base_class: true,
      literal: false,
      location: { file: '', line: n.startPosition.row + 1 },
    };
  }

  // Check if it's an identifier (class reference)
  if (firstArg.type === 'identifier') {
    const typeName = firstArg.text;
    // Check if it's a local variable → dynamic
    if (localNames.has(typeName)) {
      return {
        form,
        expected: 'dynamic',
        is_base_class: false,
        literal: false,
        location: { file: '', line: n.startPosition.row + 1 },
      };
    }
    const isBaseClass = isBaseExceptionClass(typeName);
    return {
      form,
      expected: isBaseClass ? 'base-class' : 'specific-subclass',
      expected_type: typeName,
      is_base_class: isBaseClass,
      literal: true,
      location: { file: '', line: n.startPosition.row + 1 },
    };
  }

  // Variable/expression → dynamic
  return {
    form,
    expected: 'dynamic',
    is_base_class: false,
    literal: false,
    location: { file: '', line: n.startPosition.row + 1 },
  };
}

/**
 * Check if a type name is a base exception class (Exception, BaseException).
 * Note: Python's Error is not a base class, but pytest.raises can accept Error.
 */
function isBaseExceptionClass(typeName: string): boolean {
  return typeName === 'Exception' || typeName === 'BaseException' || typeName === 'Error';
}

/**
 * Plan D (task 4) — classify one node as a recognized assertion. `direct` marks
 * the recognized direct-assertion classes (assert statement, assert* method,
 * pytest.raises) that the TS adapter's `unestablished_assertions` counts; helper
 * calls and unresolved calls are NOT direct (they are `unclassified_constructs`).
 */
function classifyPythonAssertion(
  n: StNode,
  ctx: FileCallContext | undefined,
  localNames: ReadonlySet<string>,
  unresolvedCallReasons: string[],
): { kind: EvidenceStrength; direct: boolean; helper: boolean; exceptionSpecificity?: ExceptionSpecificity } | null {
  if (n.type === 'assert_statement') {
    return { kind: EvidenceStrength.EXECUTION_ESTABLISHED, direct: true, helper: false };
  }
  if (n.type !== 'call') {
    return null;
  }
  const fn = n.childForFieldName('function');
  const attr = fn !== null && fn.type === 'attribute' ? fn.childForFieldName('attribute') : null;
  if (attr !== null && (ASSERTION_METHODS.has(attr.text) || attr.text === 'raises')) {
    if (attr.text === 'raises') {
      const receiver = fn!.childForFieldName('object');
      const isPytest = receiver !== null && receiver.type === 'identifier' && receiver.text === 'pytest';
      const specificity = classifyPythonExceptionSpecificity(n, 'pytest.raises', localNames);
      return {
        kind: isPytest ? EvidenceStrength.EXECUTION_ESTABLISHED : EvidenceStrength.UNSUPPORTED,
        direct: isPytest,
        helper: false,
        exceptionSpecificity: specificity,
      };
    }
    // Check for assertRaises (unittest.TestCase method)
    if (attr.text === 'assertRaises') {
      const specificity = classifyPythonExceptionSpecificity(n, 'assertRaises', localNames);
      return {
        kind: EvidenceStrength.EXECUTION_ESTABLISHED,
        direct: true,
        helper: false,
        exceptionSpecificity: specificity,
      };
    }
    return { kind: EvidenceStrength.EXECUTION_ESTABLISHED, direct: true, helper: false };
  }
  if (fn !== null && fn.type === 'identifier') {
    const name = fn.text;
    if (ctx !== undefined && ctx.helperNames.has(name)) {
      return { kind: EvidenceStrength.SYNTAX_OBSERVED, direct: false, helper: true };
    }
    if (ctx !== undefined) {
      const unresolved = unresolvedCallReasonForName(name, ctx, localNames);
      if (unresolved !== undefined && !unresolvedCallReasons.includes(unresolved)) {
        unresolvedCallReasons.push(unresolved);
      }
    }
  }
  return null;
}

const MOCK_FIXTURE_ARG_NAMES = new Set(['monkeypatch', 'mocker']);

function pythonRootIdentifierName(node: StNode): string | null {
  let cur: StNode = node;
  while (cur.type === 'attribute') {
    const obj = cur.childForFieldName('object');
    if (obj === null) break;
    cur = obj;
  }
  return cur.type === 'identifier' ? cur.text : null;
}

/** Checks if receiver is a mock-module alias (mock, mocker). */
function isMockModuleAliasReceiver(obj: StNode | null, objText: string): boolean {
  return obj?.type === 'identifier' && (objText === 'mock' || objText === 'mocker');
}

/** Checks if receiver is unittest.mock (attribute form). */
function isUnittestMockReceiver(obj: StNode | null, objText: string): boolean {
  return obj?.type === 'attribute' && objText === 'unittest.mock';
}

/** Checks if receiver is a known mock binding from an earlier factory call. */
function isBindingContextReceiver(obj: StNode | null, objText: string, currentBindings: Set<string>): boolean {
  return obj?.type === 'identifier' && currentBindings.has(objText);
}

/** Checks if inner receiver of .patch.object is mock/mocker/unittest.mock. */
function isObjectPatchOnMockModule(innerObj: StNode | null, innerObjText: string): boolean {
  // Check if inner receiver is mocker/mock (identifier)
  if (innerObj?.type === 'identifier' && (innerObjText === 'mock' || innerObjText === 'mocker')) {
    return true;
  }
  // Check if inner receiver is unittest.mock (attribute)
  if (innerObj?.type === 'attribute' && innerObjText === 'unittest.mock') {
    return true;
  }
  return false;
}

function hasPatchOrObjectAncestor(fn: StNode, currentBindings: Set<string>): boolean {
  const attr = fn.childForFieldName('attribute');
  if (attr === null) return false;
  const name = attr.text;
  const obj = fn.childForFieldName('object');
  const objText = obj?.text ?? '';

  // Handle mock.patch, mocker.patch, unittest.mock.patch, mock.Mock, mocker.Mock, mock.MagicMock, mocker.start
  if (name === 'patch' || name === 'Mock' || name === 'MagicMock' || name === 'start') {
    if (
      isMockModuleAliasReceiver(obj, objText) ||
      isUnittestMockReceiver(obj, objText) ||
      isBindingContextReceiver(obj, objText, currentBindings)
    ) {
      return true;
    }
  }
  // Handle mock.patch.object, mocker.patch.object, unittest.mock.patch.object
  // Also: patcher.start() where patcher is a known mock binding
  if (name === 'object') {
    const innerObj = obj?.childForFieldName('object') ?? null;
    if (isObjectPatchOnMockModule(innerObj, innerObj?.text ?? '')) {
      return true;
    }
    // patcher.start() where patcher is a known mock binding
    if (isBindingContextReceiver(obj, objText, currentBindings)) {
      return true;
    }
  }
  return false;
}

function isPythonMockFactoryCall(node: StNode, currentBindings: Set<string> = new Set()): boolean {
  if (node.type !== 'call') return false;
  const fn = node.childForFieldName('function');
  if (fn === null) return false;
  // Direct call: MagicMock() or Mock()
  if (fn.type === 'identifier') {
    return fn.text === 'MagicMock' || fn.text === 'Mock';
  }
  // Attribute call: mock.patch, mocker.patch, mock.patch.object, patcher.start(), etc.
  if (fn.type === 'attribute') {
    return hasPatchOrObjectAncestor(fn, currentBindings);
  }
  return false;
}

function getAsPatternAlias(asPat: StNode): StNode | null {
  return asPat.childForFieldName('alias') ?? (asPat.children ?? []).find((c) => c.type === 'as_pattern_target') ?? null;
}

function collectMockFromWithItem(node: StNode, names: Set<string>): void {
  const value = node.childForFieldName('value');
  if (value === null) return;
  // Handle as_pattern wrapper for context manager bindings
  const asPat =
    value.type === 'as_pattern' ? value : ((node.children ?? []).find((c) => c.type === 'as_pattern') ?? null);
  if (asPat !== null) {
    const innerCall = (asPat.children ?? []).find((c) => c.type === 'call') ?? null;
    if (innerCall !== null && isPythonMockFactoryCall(innerCall, names)) {
      const alias = getAsPatternAlias(asPat);
      if (alias !== null) collectPatternIdentifiers(alias, names);
    }
  } else if (isPythonMockFactoryCall(value, names)) {
    const aliasNode = node.childForFieldName('alias');
    if (aliasNode !== null) collectPatternIdentifiers(aliasNode, names);
  }
}

function collectMockFromCall(node: StNode, names: Set<string>): void {
  const fn = node.childForFieldName('function');
  if (fn === null || fn.type !== 'attribute') return;
  const attr = fn.childForFieldName('attribute');
  const obj = fn.childForFieldName('object');
  if (attr === null || obj === null) return;

  // Helper to extract and add first argument as mock target
  const addFirstArgAsTarget = (): void => {
    const args = node.childForFieldName('arguments');
    if (args === null) return;
    const first = (args.children ?? []).find((c) => c.type !== '(' && c.type !== ')' && c.type !== ',');
    if (first !== undefined) {
      const root = pythonRootIdentifierName(first);
      if (root !== null) names.add(root);
    }
  };

  // monkeypatch.setattr/delattr/setitem/delitem(target, ...)
  const isMonkeypatchMutation =
    obj.type === 'identifier' &&
    obj.text === 'monkeypatch' &&
    (attr.text === 'setattr' || attr.text === 'delattr' || attr.text === 'setitem' || attr.text === 'delitem');
  if (isMonkeypatchMutation) {
    addFirstArgAsTarget();
  }

  // mocker.patch.object/unittest.mock.patch.object
  if (attr.text === 'object' && obj.type === 'attribute') {
    const innerRecv = obj.childForFieldName('object');
    const innerRecvText = innerRecv?.text ?? '';
    if (isObjectPatchOnMockModule(innerRecv, innerRecvText)) {
      addFirstArgAsTarget();
    }
  }
}

function collectPythonMockBindings(body: StNode, paramNames: readonly string[]): Set<string> {
  const names = new Set<string>();
  for (const p of paramNames) {
    if (MOCK_FIXTURE_ARG_NAMES.has(p)) names.add(p);
  }
  const visit = (node: StNode): void => {
    if (node.type === 'string' || node.type === 'concatenated_string') return;
    if (node.type === 'assignment') {
      const right = node.childForFieldName('right');
      const left = node.childForFieldName('left');
      if (right !== null && left !== null && isPythonMockFactoryCall(right, names)) {
        collectPatternIdentifiers(left, names);
      }
    }
    if (node.type === 'with_item') {
      collectMockFromWithItem(node, names);
    }
    if (node.type === 'call') {
      collectMockFromCall(node, names);
    }
    // Intentional asymmetry: bindings skip nested defs (bindings do not cross a def boundary —
    // Python scoping), while collectMockDependentAssertions attributes assertions anywhere in
    // the body (a nested-def assertion referencing a body-level binding depends on it). By design.
    if (PYTHON_NESTED_DEF_TYPES.has(node.type) && node !== body) return;
    for (let i = 0; i < node.childCount; i += 1) {
      const child = node.child(i);
      if (child !== null) visit(child);
    }
  };
  visit(body);
  return names;
}

function pythonNodeReferencesBinding(node: StNode, bindings: ReadonlySet<string>): boolean {
  if (node.type === 'identifier') return bindings.has(node.text);
  if (node.type === 'string' || node.type === 'concatenated_string') return false;
  for (let i = 0; i < node.childCount; i += 1) {
    const child = node.child(i);
    if (child !== null && pythonNodeReferencesBinding(child, bindings)) return true;
  }
  return false;
}

interface MockDependentAssertion {
  count: number;
  reasons: string[];
}

function collectMockDependentAssertions(node: StNode, mockBindings: ReadonlySet<string>): MockDependentAssertion {
  const reasons: string[] = [];
  if (mockBindings.size === 0) return { count: 0, reasons: [] };
  const visit = (n: StNode): void => {
    if (n.type === 'assert_statement' && pythonNodeReferencesBinding(n, mockBindings)) {
      reasons.push(`mock-dependent assertion at line ${n.startPosition.row + 1}`);
    }
    for (let i = 0; i < n.childCount; i += 1) {
      const child = n.child(i);
      if (child !== null) visit(child);
    }
  };
  visit(node);
  return { count: reasons.length, reasons };
}

function countAsserts(node: StNode, ctx?: FileCallContext): AssertCount {
  const strength: EvidenceStrength[] = [];
  let total = 0;
  let helperCallCount = 0;
  let unestablishedCount = 0;
  const unresolvedCallReasons: string[] = [];
  const unestablishedCategories: UnestablishedCategory[] = [];
  const candidates: AssertCandidate[] = [];
  const exceptionSpecificities: ExceptionSpecificity[] = [];
  const localNames = new Set<string>();
  if (ctx !== undefined) collectLocalNames(node, localNames);
  // Plan D (task 4/6) — `reason` carries the outermost disqualifier; a loop with
  // a static non-empty proof is a D1 candidate (reason 'loop'), and never sets
  // `established` (Q1). `cand` is the candidate proof for that loop.
  const visit = (
    n: StNode,
    reason: UnestablishedCategory | undefined,
    cand:
      { loop_form: string; proof: string; binding_key?: string; size_literal?: string; size_line?: number } | undefined,
  ): void => {
    const classified = classifyPythonAssertion(n, ctx, localNames, unresolvedCallReasons);
    if (classified !== null) {
      if (classified.helper) {
        helperCallCount += 1;
      }
      total += 1;
      const nested = reason !== undefined;
      strength.push(nested ? EvidenceStrength.SYNTAX_OBSERVED : classified.kind);
      // CT-EXC-001 — collect exception specificity
      if (classified.exceptionSpecificity !== undefined) {
        exceptionSpecificities.push(classified.exceptionSpecificity);
      }
      if (classified.helper && ctx !== undefined) {
        // P2-17: the counted same-file helper call resolves the helper's
        // body — its direct assert nodes count (SYNTAX_OBSERVED only,
        // never EXECUTION_ESTABLISHED).
        const fn = n.childForFieldName('function');
        if (fn !== null && fn.type === 'identifier') {
          const bodyAsserts = ctx.helperBodyAsserts.get(fn.text);
          if (bodyAsserts !== undefined) {
            for (const _b of bodyAsserts) {
              total += 1;
              strength.push(EvidenceStrength.SYNTAX_OBSERVED);
            }
          }
        }
      }
      if (classified.direct && nested) {
        unestablishedCount += 1;
        if (!unestablishedCategories.includes(reason!)) {
          unestablishedCategories.push(reason!);
        }
        if (reason === 'loop' && cand !== undefined) {
          candidates.push({
            loop_form: cand.loop_form,
            proof: cand.proof,
            line: n.startPosition.row + 1,
            ...(cand.binding_key !== undefined
              ? { binding_key: cand.binding_key, size_literal: cand.size_literal, size_line: cand.size_line }
              : {}),
          });
        }
      }
    }
    for (let i = 0; i < n.childCount; i += 1) {
      const child = n.child(i);
      if (child === null) {
        continue;
      }
      let childReason = reason;
      let childCand = cand;
      if (childReason === undefined) {
        if (PYTHON_LOOP_TYPES.has(child.type)) {
          const disqualified = pythonLoopBodyDisqualifies(child);
          const loopProof = disqualified ? null : (pythonLoopProof(child) ?? pythonStaticSizeCandidate(child));
          if (loopProof !== null) {
            childReason = 'loop';
            childCand = loopProof;
          } else {
            childReason = 'nested';
          }
        } else if (PYTHON_NESTED_DEF_TYPES.has(child.type)) {
          childReason = 'callback';
        } else if (PYTHON_BRANCH_TYPES.has(child.type)) {
          childReason = 'nested';
        }
      }
      visit(child, childReason, childCand);
    }
  };
  visit(node, undefined, undefined);
  return {
    total,
    strength,
    helperCallCount,
    unresolvedCallReasons,
    unestablished: { count: unestablishedCount, categories: unestablishedCategories },
    candidates,
    ...(exceptionSpecificities.length > 0 ? { exceptionSpecificity: exceptionSpecificities } : {}),
  };
}

function hasSelfAssertCall(node: StNode): boolean {
  // shortcut: tree-sitter body walk, skip string nodes so snippet literals cannot false-positive
  if (node.type === 'call') {
    const fn = node.childForFieldName('function');
    if (fn !== null && fn.type === 'attribute') {
      const attr = fn.childForFieldName('attribute');
      const receiver = fn.childForFieldName('object');
      if (
        attr !== null &&
        attr.text.startsWith('assert') &&
        receiver !== null &&
        receiver.type === 'identifier' &&
        receiver.text === 'self'
      ) {
        return true;
      }
    }
  }
  if (node.type === 'string' || node.type === 'concatenated_string') return false;
  if (PYTHON_NESTED_DEF_TYPES.has(node.type)) return false;
  for (let i = 0; i < node.childCount; i += 1) {
    const child = node.child(i);
    if (child !== null && hasSelfAssertCall(child)) return true;
  }
  return false;
}

function inferPythonFramework(node: StNode, inClass: boolean): string {
  if (inClass) return 'unittest';
  const body = node.childForFieldName('body');
  if (body !== null && hasSelfAssertCall(body)) return 'unittest';
  return 'pytest';
}

function walkNative(root: StNode): ParsedPython {
  const ctx = collectFileDefs(root);
  const tests: PythonTest[] = [];
  const addTest = (node: StNode, inClass: boolean): void => {
    const nameNode = node.childForFieldName('name');
    if (nameNode === null) return;
    const { cases, fixtureArgReason } = computeCasesForTest(node, inClass);
    const body = node.childForFieldName('body') ?? node;
    const mockBindings = collectPythonMockBindings(body, extractParamNames(node));
    const assertCounts = countAsserts(body, ctx);
    const declarationState = pythonDeclarationState(decoratorNodes(node));
    tests.push({
      name: nameNode.text,
      // startPosition.row is 0-based; TestIdentity lines are 1-based.
      line: node.startPosition.row + 1,
      // endPosition.row is 0-based and points at the LAST character of the
      // body, so +1 is the inclusive 1-based last line of the declaration.
      end: node.endPosition.row + 1,
      given: decoratedWithGiven(node),
      asserts: {
        ...assertCounts,
        mockDependentCount: collectMockDependentAssertions(body, mockBindings),
      },
      framework: inferPythonFramework(node, inClass),
      ...(cases !== undefined ? { cases } : {}),
      ...(fixtureArgReason !== undefined ? { fixtureArgReason } : {}),
      ...(declarationState !== undefined ? { declarationState } : {}),
    });
  };
  for (const node of root.children ?? []) {
    if (node.type === 'decorated_definition') {
      const fn = (node.children ?? []).find((child) => child.type === 'function_definition');
      if (fn !== undefined && isTestFunction(fn)) addTest(fn, false);
    } else if (isTestFunction(node)) {
      addTest(node, false);
    } else if (node.type === 'class_definition') {
      const nameNode = node.childForFieldName('name');
      const className = nameNode === null ? '' : nameNode.text;
      const body = node.childForFieldName('body');
      if (className.startsWith('Test') && body !== null) {
        for (const member of body.children ?? []) {
          // Mirror the module-level unwrap: decorated class methods arrive as
          // decorated_definition wrapping the function_definition.
          if (member.type === 'decorated_definition') {
            const fn = (member.children ?? []).find((child) => child.type === 'function_definition');
            if (fn !== undefined && isTestFunction(fn)) addTest(fn, true);
          } else if (isTestFunction(member)) {
            addTest(member, true);
          }
        }
      }
    }
  }
  return { tests, totalAsserts: tests.reduce((sum, test) => sum + test.asserts.total, 0) };
}

/* ------------------------------------------------------------------ *
 * Evidence assembly (substrate-independent)
 * ------------------------------------------------------------------ */

function subject(filePath: string, declaredType: TestType, framework: string): AnalysisSubject {
  return {
    id: filePath,
    name: basename(filePath),
    file: filePath,
    language: 'python',
    framework,
    type: declaredType,
  };
}

function summary(status: AnalysisStatus, completeness: Completeness, declaredType: TestType): AnalysisSummary {
  return {
    status,
    completeness,
    scope: ANALYSIS_SCOPE,
    test_type: {
      value: declaredType,
      source: declaredType === TestType.UNKNOWN ? ClassificationSource.DEFAULT : ClassificationSource.EXPLICIT,
    },
  };
}

function coverageBlock(status: CollectionStatus): EvidenceCoverage {
  return {
    status,
    supported_frameworks: [...SUPPORTED_FRAMEWORKS],
    supported_assertion_forms: [...SUPPORTED_ASSERTION_FORMS],
  };
}

function capabilitiesOf(status: CollectionStatus): Record<string, CapabilityStatus> {
  return {
    assertion_forms:
      status === CollectionStatus.COMPLETE
        ? CapabilityStatus.AVAILABLE
        : status === CollectionStatus.PARTIAL
          ? CapabilityStatus.PARTIAL
          : CapabilityStatus.UNAVAILABLE,
    // A1 mirror — no cross-file helper resolution in milestone-1.
    custom_helper_resolution: CapabilityStatus.UNAVAILABLE,
    // KickOff:194 mirror — the test file is never executed.
    runtime_execution: CapabilityStatus.UNAVAILABLE,
  };
}

/** Relative path normalizer (backslash->slash, collapse duplicate slashes only; no resolve). */
function normalizeRelativePath(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+/g, '/');
}

function parseCoverageMapEntries(entries: string[] | undefined): Array<{ from: string; to: string }> {
  const mappings: Array<{ from: string; to: string }> = [];
  for (const entry of entries ?? []) {
    const eq = entry.indexOf('=');
    if (eq <= 0) continue;
    const from = entry.slice(0, eq);
    const to = entry.slice(eq + 1);
    if (to.length === 0) continue;
    mappings.push({ from, to });
  }
  return mappings;
}

export interface PythonCoverageFreshness {
  availability: Availability;
  status: CollectionStatus;
  reason?: string;
}

/**
 * Freshness verdict for an EXTERNAL coverage report — mirrors
 * src/providers/coverage.ts:245 (keep_guard ruling, jev/record/ct-cov-revision-2026-11-10.md).
 * analyzedRevision undefined → no freshness claim (KNOWN); otherwise a report
 * with no revision or a mismatched revision degrades to UNKNOWN/UNAVAILABLE.
 */
export function pythonCoverageFreshness(
  analyzedRevision: string | undefined,
  reportRevision: string | undefined,
): PythonCoverageFreshness {
  if (analyzedRevision === undefined) {
    return { availability: Availability.KNOWN, status: CollectionStatus.COMPLETE };
  }
  if (reportRevision === undefined) {
    return {
      availability: Availability.UNKNOWN,
      status: CollectionStatus.UNAVAILABLE,
      reason: 'report revision unknown; freshness cannot be established',
    };
  }
  if (reportRevision !== analyzedRevision) {
    return {
      availability: Availability.UNKNOWN,
      status: CollectionStatus.UNAVAILABLE,
      reason: `source revision mismatch: report ${reportRevision} != analyzed ${analyzedRevision}`,
    };
  }
  return { availability: Availability.KNOWN, status: CollectionStatus.COMPLETE };
}

/**
 * Parse a supplied coverage report into covered line numbers for the analyzed
 * file. Mirrors the TS-side shape (src/providers/coverage.ts:223): the value is
 * the list of covered line numbers. Auto-detects lcov and coverage.py JSON.
 *
 * When pickKey is supplied, select by exact normalized path equality (mapped
 * production-file semantics, ADR-038). Otherwise preserve the legacy basename
 * match for unmapped behavior.
 */
function parseCoverageReport(
  reportPath: string,
  analyzedPath: string,
  analyzedRevision?: string,
  pickKey?: string,
): ParsedPythonCoverage {
  const text = readFileSync(reportPath, 'utf8');
  const analyzed = basename(analyzedPath);
  const wanted = (key: string): boolean =>
    pickKey !== undefined ? normalizeRelativePath(key) === normalizeRelativePath(pickKey) : basename(key) === analyzed;

  if (reportPath.endsWith('.lcov') || text.includes('SF:')) {
    for (const chunk of text.split('end_of_record')) {
      const sf = chunk.match(/^SF:(.+)$/m)?.[1];
      if (sf === undefined || !wanted(sf.trim())) continue;
      const lines = [...chunk.matchAll(/^DA:(\d+),[1-9]\d*$/gm)].map((m) => Number(m[1]));
      return { value: lines, provider: 'lcov' };
    }
    const label = pickKey ?? analyzed;
    throw new Error(`no entry for ${label} in lcov report`);
  }

  const parsed = JSON.parse(text) as {
    files?: Record<string, { executed_lines?: unknown }>;
    source_revision?: string;
    sourceRevision?: string;
    revision?: string;
    meta?: { version?: string; source_revision?: string; sourceRevision?: string };
  };
  const files = parsed.files ?? {};
  for (const [key, info] of Object.entries(files)) {
    if (!wanted(key)) continue;
    const executed = info.executed_lines;
    if (!Array.isArray(executed)) throw new Error('coverage.py entry missing executed_lines');
    const meta = (parsed.meta ?? {}) as { version?: string; source_revision?: string; sourceRevision?: string };
    let sourceRevision: string | undefined;
    for (const holder of [parsed, meta]) {
      for (const key2 of ['source_revision', 'sourceRevision', 'revision'] as const) {
        const v = (holder as Record<string, unknown>)[key2];
        if (typeof v === 'string' && v.length > 0) {
          sourceRevision = v;
          break;
        }
      }
      if (sourceRevision) break;
    }
    const providerVersion = typeof meta.version === 'string' && meta.version.length > 0 ? meta.version : undefined;
    return { value: executed.map(Number), provider: 'coverage.py', providerVersion, sourceRevision };
  }
  const label = pickKey ?? analyzed;
  throw new Error(`no entry for ${label} in coverage.py report`);
}

/**
 * Per-declaration evidence for ONE test.
 *
 * `line_coverage` mirrors the per-declaration record the TypeScript side
 * produces (src/providers/coverage.ts:470): the file-level covered lines are
 * intersected with the declaration's OWN line span, so the value is a NUMBER
 * the engine can threshold (CT-COV-001: pass_at_least 1). A declaration whose
 * span holds no covered line is a measured 0, not a gap — the report parsed
 * and the file matched, so the count IS known. Provenance mirrors the
 * subject-level record of the same report (EXTERNAL — the coverage report is
 * an external artifact this adapter consumes; per task 1.5 the subject-level
 * record rides EXTERNAL provenance with the report's provider id).
 *
 * `mutation_score` mirrors the subject-level convention: the collector has no
 * mutation report, so the record is UNKNOWN with the canonical gap reason (the
 * TypeScript adapter emits no per-declaration mutation record either).
 */
/** Weakest-to-strongest rank for picking the weakest assertion strength. */
function strengthRank(value: EvidenceStrength): number {
  if (value === EvidenceStrength.UNSUPPORTED) return 2;
  if (value === EvidenceStrength.SYNTAX_OBSERVED) return 1;
  return 0;
}

/** The weakest assertion strength in a test (or SYNTAX_OBSERVED for an @given test). */
function computeTestStrength(test: PythonTest): EvidenceStrength | undefined {
  if (!test.given) {
    return (
      test.asserts.strength.reduce<EvidenceStrength | undefined>((weakest, s) => {
        if (weakest === undefined) return s;
        return strengthRank(s) > strengthRank(weakest) ? s : weakest;
      }, undefined) ?? undefined
    );
  }
  return test.asserts.total > 0 ? EvidenceStrength.SYNTAX_OBSERVED : undefined;
}

/** The de-duplicated unclassified/opaque reason list for a test's assertion_count record. */
function collectUnclassifiedReasons(test: PythonTest): string[] {
  const reasons: string[] = [];
  if (test.cases?.reason !== undefined) {
    reasons.push(test.cases.reason);
  }
  if (test.fixtureArgReason !== undefined) {
    reasons.push(test.fixtureArgReason);
  }
  if (test.asserts.helperCallCount > 0 && !reasons.includes(CUSTOM_HELPER_REASON)) {
    reasons.push(CUSTOM_HELPER_REASON);
  }
  for (const r of test.asserts.unresolvedCallReasons) {
    if (!reasons.includes(r)) reasons.push(r);
  }
  return reasons;
}

/** Per-declaration evidence map. */
type EvidenceMap = Record<string, ReturnType<typeof makeEvidenceRecord>>;

type ScopedPerDecl = {
  mode: 'scoped';
  value: 0 | 1;
  testFile: string;
  report: ParsedPythonCoverage;
  fresh: boolean;
};

/** Per-declaration coverage status: @given declarations are PARTIAL. */
function testCoverageStatus(test: PythonTest): CollectionStatus {
  return test.given ? CollectionStatus.PARTIAL : CollectionStatus.COMPLETE;
}

/** @given property-based count fields (present-only). */
function givenCountFields(test: PythonTest): { reason?: string; property_based?: true } {
  return test.given
    ? {
        reason: `${gapReason('unsupported-form')}: hypothesis @given property-based count (not case-exhaustive)`,
        property_based: true,
      }
    : {};
}

function unclassifiedField(reasons: string[]): {
  unclassified_constructs?: { count: number; reasons: string[] };
} {
  return reasons.length > 0 ? { unclassified_constructs: { count: 1, reasons } } : {};
}

function unestablishedField(
  count: number,
  reasons: string[],
): { unestablished_assertions?: { count: number; reasons: string[] } } {
  return count > 0 ? { unestablished_assertions: { count, reasons } } : {};
}

/** AD-2 C6: additive per-case surface on assertion_count (present-only, EXPANDABLE literal only). */
function addParametrizeCases(record: ReturnType<typeof makeEvidenceRecord>, test: PythonTest): void {
  if (test.cases === undefined || test.cases.reason !== undefined) {
    return;
  }
  const acAny = record as unknown as Record<string, unknown>;
  acAny.parametrize_case_count = test.cases.count;
  acAny.parametrize_cases = Array.from({ length: test.cases.count }, (_, i) => ({ index: i }));
}

function buildAssertionCountRecord(
  test: PythonTest,
  unclassifiedReasons: string[],
  unestablishedCount: number,
  unestablishedReasons: string[],
): ReturnType<typeof makeEvidenceRecord> {
  const record = makeEvidenceRecord({
    type: EVIDENCE_ASSERTION_COUNT,
    value: test.asserts.total,
    availability: test.given ? Availability.KNOWN : deriveAvailability(CollectionStatus.COMPLETE),
    provenance: Provenance.DIRECT,
    source: ANALYZER_ID,
    collector_version: COLLECTOR_VERSION,
    scope: ANALYSIS_SCOPE,
    coverage: coverageBlock(testCoverageStatus(test)),
    ...givenCountFields(test),
    ...unclassifiedField(unclassifiedReasons),
    ...unestablishedField(unestablishedCount, unestablishedReasons),
    evidenceStrength: computeTestStrength(test),
  });
  addParametrizeCases(record, test);
  // CT-EXC-001 — present-only exception_specificity for exception-accepting assertions
  // (pytest.raises / assertRaises), mirroring the TS collector's attachment.
  const exceptionSpecificities = test.asserts.exceptionSpecificity;
  if (exceptionSpecificities !== undefined && exceptionSpecificities.length > 0) {
    record.exception_specificity = exceptionSpecificities;
  }
  // WP3 task 6 (CT-INT-006, R1/R2) — present-only declaration_state for
  // recognized skip/skipif/xfail/expectedFailure decorators (contract §3).
  if (test.declarationState !== undefined) {
    record.declaration_state = test.declarationState;
  }
  return record;
}

function mutationScoreRecord(): ReturnType<typeof makeEvidenceRecord> {
  return makeEvidenceRecord({
    type: 'mutation_score',
    value: undefined,
    availability: Availability.UNKNOWN,
    provenance: Provenance.DIRECT,
    source: ANALYZER_ID,
    collector_version: COLLECTOR_VERSION,
    scope: ANALYSIS_SCOPE,
    coverage: coverageBlock(CollectionStatus.UNAVAILABLE),
    reason: gapReason('no-mutation-report'),
  });
}

function unestablishedSignalRecord(
  test: PythonTest,
  count: number,
  reasons: string[],
): ReturnType<typeof makeEvidenceRecord> {
  return makeEvidenceRecord({
    type: EVIDENCE_UNESTABLISHED_ASSERTION,
    value: count,
    availability: Availability.KNOWN,
    provenance: Provenance.DIRECT,
    source: ANALYZER_ID,
    collector_version: COLLECTOR_VERSION,
    scope: ANALYSIS_SCOPE,
    coverage: coverageBlock(testCoverageStatus(test)),
    unestablished_assertions: { count, reasons },
    evidenceStrength: EvidenceStrength.SYNTAX_OBSERVED,
  });
}

function scopedLineCoverageRecord(
  filePath: string,
  test: PythonTest,
  perDecl: ScopedPerDecl,
): ReturnType<typeof makeEvidenceRecord> {
  return makeEvidenceRecord({
    type: 'line_coverage',
    value: perDecl.value,
    availability: Availability.KNOWN,
    provenance: Provenance.EXTERNAL,
    source: ANALYZER_ID,
    collector_version: COLLECTOR_VERSION,
    scope: ANALYSIS_SCOPE,
    coverage: coverageBlock(CollectionStatus.COMPLETE),
    location: { file: filePath, line: test.line },
    provider: perDecl.report.provider,
    provider_version: perDecl.report.providerVersion,
    source_revision: perDecl.report.sourceRevision ?? 'unknown',
    reason: `coverage evidence from a run scoped to ${perDecl.testFile}`,
  });
}

function attributedLineCoverageRecord(
  filePath: string,
  test: PythonTest,
  covered: { lines: number[]; report: ParsedPythonCoverage },
): ReturnType<typeof makeEvidenceRecord> {
  return makeEvidenceRecord({
    type: 'line_coverage',
    value: intersectLines(toLineSet(covered.lines), test.line, test.end),
    availability: Availability.KNOWN,
    provenance: Provenance.EXTERNAL,
    source: ANALYZER_ID,
    collector_version: COLLECTOR_VERSION,
    scope: ANALYSIS_SCOPE,
    coverage: coverageBlock(CollectionStatus.COMPLETE),
    location: { file: filePath, line: test.line },
    provider: covered.report.provider,
    provider_version: covered.report.providerVersion,
    source_revision: covered.report.sourceRevision ?? 'unknown',
  });
}

function lineCoverageRecord(
  filePath: string,
  test: PythonTest,
  covered: { lines: number[]; report: ParsedPythonCoverage } | undefined,
  perDecl: ScopedPerDecl | undefined,
): ReturnType<typeof makeEvidenceRecord> | undefined {
  if (perDecl?.mode === 'scoped' && perDecl.fresh) {
    return scopedLineCoverageRecord(filePath, test, perDecl);
  }
  return covered === undefined ? undefined : attributedLineCoverageRecord(filePath, test, covered);
}

function freshExecutionProofRecord(
  filePath: string,
  test: PythonTest,
  perDecl: ScopedPerDecl,
): ReturnType<typeof makeEvidenceRecord> {
  const revision = perDecl.report.sourceRevision ?? 'unknown';
  const proof = makeEvidenceRecord({
    type: 'execution_proof',
    value: perDecl.report.value.length,
    availability: Availability.KNOWN,
    provenance: Provenance.EXTERNAL,
    source: ANALYZER_ID,
    collector_version: COLLECTOR_VERSION,
    scope: ANALYSIS_SCOPE,
    coverage: coverageBlock(CollectionStatus.COMPLETE),
    provider: perDecl.report.provider,
    provider_version: perDecl.report.providerVersion,
    source_revision: revision,
    covered_assertion_lines: [...perDecl.report.value],
    source_tier: 'tier1',
    location: { file: filePath, line: test.line },
    reason: `execution proof covers declaration at line ${test.line} (run scoped to ${perDecl.testFile}; revision ${revision} matches; per-test-run attested; single-declaration span)`,
  });
  proof.per_test_run = true;
  return proof;
}

function staleExecutionProofRecord(
  filePath: string,
  test: PythonTest,
  perDecl: ScopedPerDecl,
): ReturnType<typeof makeEvidenceRecord> {
  const revision = perDecl.report.sourceRevision ?? 'unknown';
  return makeEvidenceRecord({
    type: 'execution_proof',
    value: undefined,
    availability: Availability.UNKNOWN,
    provenance: Provenance.EXTERNAL,
    source: ANALYZER_ID,
    collector_version: COLLECTOR_VERSION,
    scope: ANALYSIS_SCOPE,
    coverage: coverageBlock(CollectionStatus.PARTIAL),
    provider: perDecl.report.provider,
    provider_version: perDecl.report.providerVersion,
    source_revision: revision,
    source_tier: 'tier2',
    location: { file: filePath, line: test.line },
    reason: `stale execution proof: run-scoped coverage revision ${revision} does not match the analysed revision`,
  });
}

/** ADR-048 (plan D task 7) — the scoped run proof, fresh (KNOWN) or stale (UNKNOWN). */
function runExecutionProofRecord(
  filePath: string,
  test: PythonTest,
  perDecl: ScopedPerDecl | undefined,
): ReturnType<typeof makeEvidenceRecord> | undefined {
  if (perDecl?.mode !== 'scoped') {
    return undefined;
  }
  return perDecl.fresh
    ? freshExecutionProofRecord(filePath, test, perDecl)
    : staleExecutionProofRecord(filePath, test, perDecl);
}

/** Plan D.1 (K1) — DIRECT-tier static size proof record, or undefined. */
function directStaticProofRecord(
  filePath: string,
  test: PythonTest,
  existing: ReturnType<typeof makeEvidenceRecord> | undefined,
): ReturnType<typeof makeEvidenceRecord> | undefined {
  const candidates = (test.asserts.candidates ?? []).filter((candidate) => candidate.binding_key !== undefined);
  if (candidates.length === 0 || (existing !== undefined && existing.availability === Availability.KNOWN)) {
    return undefined;
  }
  const lines = [...new Set(candidates.map((candidate) => candidate.line))].sort((a, b) => a - b);
  const record = makeEvidenceRecord({
    type: 'execution_proof',
    value: lines.length,
    availability: Availability.KNOWN,
    provenance: Provenance.DIRECT,
    source: ANALYZER_ID,
    collector_version: COLLECTOR_VERSION,
    scope: ANALYSIS_SCOPE,
    coverage: coverageBlock(testCoverageStatus(test)),
    covered_assertion_lines: lines,
    source_tier: 'direct-static-size',
    location: { file: filePath, line: candidates[0].size_line ?? test.line },
    reason: `static size proof: ${candidates
      .map(
        (candidate) => `${candidate.binding_key} non-empty (${candidate.size_literal} at line ${candidate.size_line})`,
      )
      .join('; ')} — in-loop assert(s) at line(s) ${lines.join(', ')}`,
  });
  if (existing === undefined) {
    return record;
  }
  const note = existing.reason ?? 'unattested run proof';
  return { ...record, reason: `${record.reason} (stale external execution proof ignored: ${note})` };
}

function assignIfDefined(
  evidence: EvidenceMap,
  key: string,
  record: ReturnType<typeof makeEvidenceRecord> | undefined,
): void {
  if (record !== undefined) {
    evidence[key] = record;
  }
}

function testEvidence(
  filePath: string,
  test: PythonTest,
  covered: { lines: number[]; report: ParsedPythonCoverage } | undefined,
  perDecl: ScopedPerDecl | undefined,
): EvidenceMap {
  const unestablished = test.asserts.unestablished;
  const unestablishedCount = unestablished?.count ?? 0;
  const unestablishedReasons = (unestablished?.categories ?? []).map(unestablishedReason);
  const evidence: EvidenceMap = {
    [EVIDENCE_ASSERTION_COUNT]: buildAssertionCountRecord(
      test,
      collectUnclassifiedReasons(test),
      unestablishedCount,
      unestablishedReasons,
    ),
    mutation_score: mutationScoreRecord(),
  };
  if (unestablishedCount > 0) {
    evidence[EVIDENCE_UNESTABLISHED_ASSERTION] = unestablishedSignalRecord(
      test,
      unestablishedCount,
      unestablishedReasons,
    );
  }
  assignIfDefined(evidence, 'line_coverage', lineCoverageRecord(filePath, test, covered, perDecl));
  const runProof = runExecutionProofRecord(filePath, test, perDecl);
  assignIfDefined(evidence, 'execution_proof', runProof);
  assignIfDefined(evidence, 'execution_proof', directStaticProofRecord(filePath, test, runProof));
  // ADR-050 — mock_interception_unverified: emitted only when count > 0 (present-only).
  // Count = mock-dependent recognized assertions (mock/monkeypatch binding).
  // Diagnostic context only; never changes `established`. When count = 0, the signal records PASS in the rule's local_decision.
  //
  // D-20261217-2 (P5.4 ruling B): `mockDependentCount === undefined` means the
  // substrate could NOT establish the signal (the python3-ast fallback omits
  // it) — MISSING EVIDENCE, not verified absence. Emit an UNKNOWN record so
  // CT-INT-005 degrades to INDETERMINATE instead of reading absent-as-zero PASS.
  // Native count = 0 keeps the absent → PASS (genuine negative) path.
  const mockDependent = test.asserts.mockDependentCount;
  if (mockDependent === undefined) {
    evidence[EVIDENCE_MOCK_INTERCEPTION_UNVERIFIED] = {
      type: EVIDENCE_MOCK_INTERCEPTION_UNVERIFIED,
      value: undefined,
      availability: Availability.UNKNOWN,
      provenance: Provenance.DIRECT,
      source: ANALYZER_ID,
      collector_version: COLLECTOR_VERSION,
      scope: ANALYSIS_SCOPE,
      coverage: coverageBlock(testCoverageStatus(test)),
      reason:
        'python3-ast fallback substrate cannot establish mock_interception_unverified ' +
        '(mockDependentCount omitted) — missing evidence, not verified absent',
    };
  } else if (mockDependent.count > 0) {
    evidence[EVIDENCE_MOCK_INTERCEPTION_UNVERIFIED] = {
      type: EVIDENCE_MOCK_INTERCEPTION_UNVERIFIED,
      value: mockDependent.count,
      availability: Availability.KNOWN,
      provenance: Provenance.DIRECT,
      source: ANALYZER_ID,
      collector_version: COLLECTOR_VERSION,
      scope: ANALYSIS_SCOPE,
      coverage: coverageBlock(testCoverageStatus(test)),
      evidenceStrength: EvidenceStrength.SYNTAX_OBSERVED,
      mock_interception_unverified: { count: mockDependent.count, reasons: mockDependent.reasons },
    };
  }
  return evidence;
}

/**
 * Collect normalized evidence for one Python test file.
 *
 * @param filePath path to the test file to analyze
 * @param options coverageReport: path to an lcov or coverage.py JSON report;
 *   declaredType: caller-declared test type, threaded like the TS collector
 *   (D-20261112-5 Q2) — never inferred, UNKNOWN when absent
 */
/**
 * Build the subject-level assertion_count record — the aggregate over the whole
 * file (D10). Carries the weakest strength classification reached by any
 * declaration: a body is only as established as its least-established assert.
 */
function buildSubjectEvidence(
  filePath: string,
  parsed: ParsedPython,
  coverageStatus: CollectionStatus,
): ReturnType<typeof makeEvidenceRecord> {
  const anyGiven = parsed.tests.some((test) => test.given);
  const record = makeEvidenceRecord({
    type: EVIDENCE_ASSERTION_COUNT,
    value: parsed.totalAsserts,
    availability: anyGiven ? Availability.KNOWN : deriveAvailability(coverageStatus),
    provenance: Provenance.DIRECT,
    source: ANALYZER_ID,
    collector_version: COLLECTOR_VERSION,
    scope: ANALYSIS_SCOPE,
    coverage: coverageBlock(coverageStatus),
    evidenceStrength: aggregateSubjectStrength(parsed),
    ...(anyGiven ? { property_based: true } : {}),
  });

  const reasonParts: string[] = [];
  if (anyGiven) {
    reasonParts.push(
      `${parsed.tests.filter((test) => test.given).length} hypothesis @given declaration(s): ` +
        `${gapReason('unsupported-form')}: property-based count (not case-exhaustive), ` +
        'so executability cannot be established statically',
    );
  }
  if (reasonParts.length > 0) {
    record.reason = reasonParts.join(' | ');
  }
  if (parsed.totalAsserts > 0) {
    record.location = { file: filePath, line: 1 };
  }
  return record;
}

function aggregateSubjectStrength(parsed: ParsedPython): EvidenceStrength | undefined {
  const rank = (v: EvidenceStrength): number =>
    v === EvidenceStrength.UNSUPPORTED ? 2 : v === EvidenceStrength.SYNTAX_OBSERVED ? 1 : 0;
  let weakest: EvidenceStrength | undefined;
  for (const test of parsed.tests) {
    const s = test.given
      ? EvidenceStrength.SYNTAX_OBSERVED
      : test.asserts.strength.reduce<EvidenceStrength | undefined>((w, cur) => {
          if (w === undefined) return cur;
          return rank(cur) > rank(w) ? cur : w;
        }, undefined);
    if (s !== undefined && (weakest === undefined || rank(s) > rank(weakest))) weakest = s;
  }
  return weakest;
}

class PythonParseFailure extends Error {
  constructor(
    public readonly kind: 'failed' | 'unsupported',
    message: string,
  ) {
    super(message);
  }
}

function parsePythonSource(sourceText: string, filePath: string, probe: SubstrateProbe | undefined): ParsedPython {
  const native = loadNativeParser(probe);
  if (native !== null) {
    try {
      const root: StNode | undefined = native(sourceText);
      if (root === undefined) {
        throw new Error('tree-sitter returned an unusable tree (undefined rootNode)');
      }
      // P5.4: tree-sitter recovers from syntax errors and still returns a tree;
      // root.hasError marks that recovery. Never walk a recovered tree as if it
      // were valid source — route to the python3-ast fallback instead, and when
      // both substrates reject the source the analysis is FAILED (never PASS).
      if (root.hasError === true) {
        throw new Error('tree-sitter reported a syntax error (rootNode.hasError)');
      }
      return walkNative(root);
    } catch (error) {
      try {
        return parseWithPythonAst(filePath, probe ?? PRODUCTION_PROBE);
      } catch {
        throw new PythonParseFailure('failed', `python parse failed: ${(error as Error).message}`);
      }
    }
  }
  try {
    return parseWithPythonAst(filePath, probe ?? PRODUCTION_PROBE);
  } catch (error) {
    throw new PythonParseFailure('unsupported', `no python parser available: ${(error as Error).message}`);
  }
}

interface PythonCoveredLines {
  lines: number[];
  report: ParsedPythonCoverage;
}

interface PythonScopedCoverage {
  mode: 'scoped';
  value: 0 | 1;
  testFile: string;
  report: ParsedPythonCoverage;
  /**
   * ADR-048 (plan D task 7) — the scoped run's revision freshness. `true` when
   * the report revision matches the analysed revision (a KNOWN execution proof);
   * `false` carries an UNKNOWN proof that establishes nothing (ADR-048 §4).
   */
  fresh: boolean;
}

function applyCoverageReport(
  evidence: Record<string, ReturnType<typeof makeEvidenceRecord>>,
  options: {
    coverageReport?: string;
    coverageMap?: string[];
    perTestRun?: boolean;
    analyzedRevision?: string;
  },
  filePath: string,
): { covered?: PythonCoveredLines; perDeclScoped?: PythonScopedCoverage } {
  if (options.coverageReport === undefined) return {};
  const mappings = parseCoverageMapEntries(options.coverageMap);
  const mappedEntry = mappings.find((m) => normalizeRelativePath(m.from) === normalizeRelativePath(filePath));
  const mappedTo = mappedEntry?.to;

  if (mappedTo !== undefined && options.perTestRun === true) {
    try {
      const parsed = parseCoverageReport(options.coverageReport, filePath, options.analyzedRevision, mappedTo);
      const fresh = pythonCoverageFreshness(options.analyzedRevision, parsed.sourceRevision);
      const count = lineCount(parsed.value);
      evidence.line_coverage = makeEvidenceRecord({
        type: 'line_coverage',
        value: fresh.availability === Availability.KNOWN ? count : undefined,
        availability: fresh.availability,
        provenance: Provenance.EXTERNAL,
        source: ANALYZER_ID,
        collector_version: COLLECTOR_VERSION,
        scope: ANALYSIS_SCOPE,
        coverage: coverageBlock(fresh.status),
        provider: parsed.provider,
        provider_version: parsed.providerVersion,
        source_revision: parsed.sourceRevision ?? 'unknown',
        ...(fresh.reason !== undefined
          ? { reason: fresh.reason }
          : { reason: `coverage evidence mapped to ${mappedTo}` }),
      });
      if (fresh.availability === Availability.KNOWN) {
        return {
          perDeclScoped: {
            mode: 'scoped',
            value: (count >= 1 ? 1 : 0) as 0 | 1,
            testFile: basename(filePath),
            report: parsed,
            fresh: true,
          },
        };
      }
      // ADR-048 (task 7): a stale scoped run still yields a per-declaration proof
      // ATTEMPT so CT-INT-003 can report INDETERMINATE rather than a legacy FAIL;
      // the proof carries availability UNKNOWN and no value (ADR-048 §4).
      return {
        perDeclScoped: {
          mode: 'scoped',
          value: (count >= 1 ? 1 : 0) as 0 | 1,
          testFile: basename(filePath),
          report: parsed,
          fresh: false,
        },
      };
    } catch (error) {
      const msg = (error as Error).message;
      const missing = msg.includes(`no entry for ${mappedTo}`);
      evidence.line_coverage = makeEvidenceRecord({
        type: 'line_coverage',
        value: undefined,
        availability: Availability.UNKNOWN,
        provenance: Provenance.DIRECT,
        source: ANALYZER_ID,
        collector_version: COLLECTOR_VERSION,
        scope: ANALYSIS_SCOPE,
        coverage: coverageBlock(CollectionStatus.UNAVAILABLE),
        reason: missing ? `no coverage data for ${mappedTo}` : `${gapReason('unparseable-report')}: ${msg}`,
      });
      return {};
    }
  }

  try {
    const parsed = parseCoverageReport(options.coverageReport, filePath, options.analyzedRevision);
    const fresh = pythonCoverageFreshness(options.analyzedRevision, parsed.sourceRevision);
    evidence.line_coverage = makeEvidenceRecord({
      type: 'line_coverage',
      value: fresh.availability === Availability.KNOWN ? parsed.value : undefined,
      availability: fresh.availability,
      provenance: Provenance.EXTERNAL,
      source: ANALYZER_ID,
      collector_version: COLLECTOR_VERSION,
      scope: ANALYSIS_SCOPE,
      coverage: coverageBlock(fresh.status),
      provider: parsed.provider,
      provider_version: parsed.providerVersion,
      source_revision: parsed.sourceRevision ?? 'unknown',
      ...(fresh.reason !== undefined
        ? { reason: fresh.reason }
        : mappedTo !== undefined
          ? { reason: 'coverage map supplied without --per-test-run attestation; mapped semantics not applied' }
          : {}),
    });
    if (fresh.availability === Availability.KNOWN) {
      return { covered: { lines: parsed.value, report: parsed } };
    }
    return {};
  } catch (error) {
    evidence.line_coverage = makeEvidenceRecord({
      type: 'line_coverage',
      value: undefined,
      availability: Availability.UNKNOWN,
      provenance: Provenance.DIRECT,
      source: ANALYZER_ID,
      collector_version: COLLECTOR_VERSION,
      scope: ANALYSIS_SCOPE,
      coverage: coverageBlock(CollectionStatus.UNAVAILABLE),
      reason: `${gapReason('unparseable-report')}: ${(error as Error).message}`,
    });
    return {};
  }
}

/**
 * Python collector-local options (WP-03 task 5): natively typed collector
 * inputs, including `substrateProbe` — the Python test-only narrow seam that
 * is intentionally NOT part of the public shared `AdapterOptions` contract.
 */
export interface PythonCollectorOptions {
  coverageReport?: string;
  declaredType?: TestType;
  /** Test-only substrate seam (Phase 8 C5 flake fix); native type `SubstrateProbe`. */
  substrateProbe?: SubstrateProbe;
  coverageMap?: string[];
  perTestRun?: boolean;
  analyzedRevision?: string;
}

export function buildPythonTestId(filePath: string, name: string, line: number, index: number): string {
  return `${filePath}#${name}@${line}:${index}`;
}

export function collectAnalysis(filePath: string, options: PythonCollectorOptions = {}): AnalysisOutput {
  const declaredType = options.declaredType ?? TestType.UNKNOWN;
  let sourceText: string;
  try {
    sourceText = readFileSync(filePath, 'utf8');
  } catch (error) {
    return failed(filePath, declaredType, `unable to read test file: ${(error as Error).message}`);
  }

  let parsed: ParsedPython;
  try {
    parsed = parsePythonSource(sourceText, filePath, options.substrateProbe);
  } catch (error) {
    const failure = error as PythonParseFailure;
    if (failure.kind === 'failed') {
      return failed(filePath, declaredType, failure.message);
    }
    return unsupportedParser(filePath, declaredType, failure.message);
  }

  const hasPytest = parsed.tests.some((test) => test.framework === 'pytest');
  const hasUnittest = parsed.tests.some((test) => test.framework === 'unittest');
  const framework = hasPytest ? 'pytest' : hasUnittest ? 'unittest' : SUPPORTED_FRAMEWORKS[0];
  const anyGiven = parsed.tests.some((test) => test.given);
  const coverageStatus = anyGiven ? CollectionStatus.PARTIAL : CollectionStatus.COMPLETE;

  const record = buildSubjectEvidence(filePath, parsed, coverageStatus);

  // ADR-050 — subject-level mock_interception_unverified: emitted only when aggregate count > 0 (present-only).
  // Aggregate = sum of mock-dependent counts over all declarations; reasons from each test.
  const subjectMockDependentCount = parsed.tests.reduce(
    (sum, test) => sum + (test.asserts.mockDependentCount?.count ?? 0),
    0,
  );
  const subjectMockDependentReasons = parsed.tests
    .flatMap((test) => test.asserts.mockDependentCount?.reasons ?? [])
    .map((reason, idx) => `test assertion ${idx + 1}: ${reason}`);
  const fileEvidence: Record<string, ReturnType<typeof makeEvidenceRecord>> = {
    [EVIDENCE_ASSERTION_COUNT]: record,
    mutation_score: makeEvidenceRecord({
      type: 'mutation_score',
      value: undefined,
      availability: Availability.UNKNOWN,
      provenance: Provenance.DIRECT,
      source: ANALYZER_ID,
      collector_version: COLLECTOR_VERSION,
      scope: ANALYSIS_SCOPE,
      coverage: coverageBlock(CollectionStatus.UNAVAILABLE),
      reason: gapReason('no-mutation-report'),
    }),
  };
  if (parsed.fallbackSubstrate === true) {
    // D-20261217-2 (ruling B): the fallback could not establish the mock
    // signal — missing evidence, never verified absence (subject scope).
    fileEvidence[EVIDENCE_MOCK_INTERCEPTION_UNVERIFIED] = {
      type: EVIDENCE_MOCK_INTERCEPTION_UNVERIFIED,
      value: undefined,
      availability: Availability.UNKNOWN,
      provenance: Provenance.DIRECT,
      source: ANALYZER_ID,
      collector_version: COLLECTOR_VERSION,
      scope: ANALYSIS_SCOPE,
      coverage: coverageBlock(coverageStatus),
      reason:
        'python3-ast fallback substrate cannot establish mock_interception_unverified ' +
        '(mockDependentCount omitted) — missing evidence, not verified absent',
    };
  } else if (subjectMockDependentCount > 0) {
    fileEvidence[EVIDENCE_MOCK_INTERCEPTION_UNVERIFIED] = {
      type: EVIDENCE_MOCK_INTERCEPTION_UNVERIFIED,
      value: subjectMockDependentCount,
      availability: Availability.KNOWN,
      provenance: Provenance.DIRECT,
      source: ANALYZER_ID,
      collector_version: COLLECTOR_VERSION,
      scope: ANALYSIS_SCOPE,
      coverage: coverageBlock(coverageStatus),
      evidenceStrength: EvidenceStrength.SYNTAX_OBSERVED,
      mock_interception_unverified: { count: subjectMockDependentCount, reasons: subjectMockDependentReasons },
    };
  }

  const coverageResult = applyCoverageReport(fileEvidence, options, filePath);
  const covered = coverageResult.covered;
  const perDeclScoped = coverageResult.perDeclScoped;

  // Per-line declaration index — two declarations on the SAME line would
  // otherwise share an id. Valid python cannot produce that (a `def` owns its
  // logical line), so the index is 0 in practice; it keeps the python id
  // shape identical to the typescript adapter's, shortcut: one counter per
  // line, incremented in source order (`parsed.tests` is already in source
  // order).
  const perLine = new Map<number, number>();

  return {
    subject: subject(filePath, declaredType, framework),
    analysis: summary(
      AnalysisStatus.SUCCESS,
      coverageStatus === CollectionStatus.COMPLETE ? Completeness.COMPLETE : Completeness.INCOMPLETE,
      declaredType,
    ),
    evidence: fileEvidence,
    capabilities: capabilitiesOf(coverageStatus),
    tests: parsed.tests.map((test) => {
      const index = perLine.get(test.line) ?? 0;
      perLine.set(test.line, index + 1);
      return {
        test: {
          // Deterministic: file + test name + source line + per-line
          // declaration index. No clock, no randomness.
          id: buildPythonTestId(filePath, test.name, test.line, index),
          name: test.name,
          line: test.line,
          declaration: 'def',
          framework: test.framework,
        },
        framework: test.framework,
        analysis: summary(
          AnalysisStatus.SUCCESS,
          test.given ? Completeness.INCOMPLETE : Completeness.COMPLETE,
          declaredType,
        ),
        evidence: testEvidence(filePath, test, covered, perDeclScoped),
        declaration_gap: null,
      };
    }),
  };
}

function failed(filePath: string, declaredType: TestType, reason: string): AnalysisOutput {
  return {
    subject: subject(filePath, declaredType, SUPPORTED_FRAMEWORKS[0]),
    analysis: summary(AnalysisStatus.FAILED, Completeness.INCOMPLETE, declaredType),
    evidence: {
      [EVIDENCE_ASSERTION_COUNT]: makeEvidenceRecord({
        type: EVIDENCE_ASSERTION_COUNT,
        value: undefined,
        availability: deriveAvailability(CollectionStatus.UNAVAILABLE),
        provenance: Provenance.DIRECT,
        source: ANALYZER_ID,
        collector_version: COLLECTOR_VERSION,
        scope: ANALYSIS_SCOPE,
        coverage: coverageBlock(CollectionStatus.UNAVAILABLE),
        reason,
      }),
    },
    capabilities: capabilitiesOf(CollectionStatus.UNAVAILABLE),
  };
}

function unsupportedParser(filePath: string, declaredType: TestType, reason: string): AnalysisOutput {
  return {
    subject: subject(filePath, declaredType, SUPPORTED_FRAMEWORKS[0]),
    analysis: summary(AnalysisStatus.UNSUPPORTED, Completeness.NOT_APPLICABLE, declaredType),
    evidence: {
      [EVIDENCE_ASSERTION_COUNT]: makeEvidenceRecord({
        type: EVIDENCE_ASSERTION_COUNT,
        value: undefined,
        availability: deriveAvailability(CollectionStatus.UNAVAILABLE),
        provenance: Provenance.DIRECT,
        source: ANALYZER_ID,
        collector_version: COLLECTOR_VERSION,
        scope: ANALYSIS_SCOPE,
        coverage: coverageBlock(CollectionStatus.UNAVAILABLE),
        reason,
      }),
    },
    capabilities: capabilitiesOf(CollectionStatus.UNAVAILABLE),
  };
}
