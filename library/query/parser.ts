/**
 * Turns query text into a tree. The grammar, loosest binding first:
 *
 *   query    := or_expr
 *   or_expr  := and_expr ("or" and_expr)*
 *   and_expr := unary+                      terms side by side, or joined by "and"
 *   unary    := "-" unary | "not" unary | "(" or_expr ")" | term
 *
 * Nothing here throws. A function that finds a mistake records it and returns undefined, and
 * its callers pass the undefined up. `parseQuery` reports the first mistake found.
 */
import { fail } from '../errors.js';
import { lex, type RawValue, type Token, type WordToken } from './lexer.js';
import { isProblem, problem, shown } from './problems.js';
import { readWord } from './terms.js';
import {
  MAX_QUERY_DEPTH,
  MAX_QUERY_LENGTH,
  type ParseResult,
  type Query,
  type QueryError,
  type QueryNode,
  type QuerySpan,
  type SortKey,
} from './types.js';

interface State {
  input: string;
  tokens: readonly Token[];
  /** Index of the token to read next. */
  at: number;
  /** Where the last token read ends in the input. */
  end: number;
  /** The first mistake found. Set exactly when a function returns undefined. */
  error?: QueryError;
  sort?: SortKey[];
  limit?: number;
  /** The first `sort:` or `limit:` read, kept to point at if an `or` follows. */
  modifier?: QuerySpan;
  /** True once an `or` was read outside every parenthesis. */
  split: boolean;
}

type Keyword = 'or' | 'and' | 'not';

/** The keyword a token is: a bare `or`, `and` or `not` standing alone, in any case. */
function keywordOf(token: Token): Keyword | undefined {
  if (token.kind !== 'word' || token.field !== undefined || token.values.length > 1) {
    return undefined;
  }
  const value = token.values[0] as RawValue;
  if (value.quoted) return undefined;
  const word = value.text.toLowerCase();
  return word === 'or' || word === 'and' || word === 'not' ? word : undefined;
}

function peek(state: State): Token {
  return state.tokens[state.at] as Token;
}

function advance(state: State): void {
  const token = peek(state);
  state.end = token.position + token.length;
  state.at += 1;
}

function stop(state: State, error: QueryError): undefined {
  state.error = error;
  return undefined;
}

function written(state: State, span: QuerySpan): string {
  return state.input.slice(span.position, span.position + span.length);
}

/** An `or` or `and` with a side missing. */
function nothingToJoin(state: State, token: Token): undefined {
  return stop(
    state,
    problem(
      token,
      `This "${written(state, token)}" has nothing to join. Put a term on both sides of it, or remove it.`,
    ),
  );
}

const BESIDE_OR =
  'sort: and limit: apply to the whole query, so they cannot stand on one side of an "or". Put the alternatives in parentheses, as in (type:bug or label:urgent) sort:rank.';

/** One node for a list of nodes: nothing for none, the node itself for one. */
function join(kind: 'and' | 'or', children: QueryNode[]): QueryNode | null {
  const first = children[0];
  if (first === undefined) return null;
  if (children.length === 1) return first;
  const last = children[children.length - 1] as QueryNode;
  return {
    kind,
    children,
    position: first.position,
    length: last.position + last.length - first.position,
  };
}

/** Reads alternatives joined by `or`. Returns null when there is no filter here at all. */
function parseOr(state: State, depth: number): QueryNode | null | undefined {
  const sides: QueryNode[] = [];
  let before: Token | undefined;
  for (;;) {
    const side = parseAnd(state, depth);
    if (!side) return undefined;
    if (before && side.words === 0) return nothingToJoin(state, before);
    const node = join('and', side.nodes);
    if (node) sides.push(node);
    const token = peek(state);
    if (keywordOf(token) !== 'or') break;
    if (side.words === 0) return nothingToJoin(state, token);
    if (depth === 0) {
      if (state.modifier) return stop(state, problem(state.modifier, BESIDE_OR));
      state.split = true;
    }
    before = token;
    advance(state);
  }
  return join('or', sides);
}

/**
 * Reads terms until an `or`, a `)` or the end. `words` counts everything read, including
 * `sort:` and `limit:`, which leave no node behind.
 */
function parseAnd(state: State, depth: number): { nodes: QueryNode[]; words: number } | undefined {
  const nodes: QueryNode[] = [];
  let words = 0;
  let before: Token | undefined;
  for (;;) {
    const token = peek(state);
    const keyword = keywordOf(token);
    if (keyword === 'and') {
      if (words === 0 || before) return nothingToJoin(state, token);
      before = token;
      advance(state);
      continue;
    }
    if (token.kind === 'end' || token.kind === 'close' || keyword === 'or') {
      if (before) return nothingToJoin(state, before);
      return { nodes, words };
    }
    before = undefined;
    const node = parseUnary(state, depth);
    if (node === undefined) return undefined;
    if (node) nodes.push(node);
    words += 1;
  }
}

/** A `-` or `not` with no term to work on. */
function nothingToNegate(state: State, token: Token): undefined {
  const what = written(state, token);
  return stop(
    state,
    problem(
      token,
      token.kind === 'minus'
        ? 'This "-" has nothing to leave out. Put it directly in front of a term, as in -label:wontfix.'
        : `This "${what}" has nothing to leave out. Put a term after it, as in ${what} label:wontfix.`,
    ),
  );
}

/** Reads one term or group with any `-` and `not` in front. Null means `sort:` or `limit:`. */
function parseUnary(state: State, depth: number): QueryNode | null | undefined {
  const first = peek(state);
  let last = first;
  let negations = 0;
  for (;;) {
    const token = peek(state);
    if (token.kind !== 'minus' && keywordOf(token) !== 'not') break;
    last = token;
    negations += 1;
    advance(state);
    // A "-" negates only what it touches, so that "a - b" is not read as "a and not b".
    if (token.kind === 'minus' && peek(state).position > state.end) {
      return nothingToNegate(state, token);
    }
  }
  const token = peek(state);
  let node: QueryNode | null | undefined;
  if (token.kind === 'open') {
    node = parseGroup(state, depth);
  } else if (token.kind === 'word' && keywordOf(token) === undefined) {
    node = parseWord(state, token, depth, negations > 0 ? first : undefined);
  } else {
    return nothingToNegate(state, last);
  }
  if (!node || negations % 2 === 0) return node;
  // Leaving out what a group already leaves out gives the thing itself, as "--a" does.
  if (node.kind === 'not') return node.child;
  return { kind: 'not', child: node, position: first.position, length: state.end - first.position };
}

/** Reads a group in parentheses. The next token is the `(`. */
function parseGroup(state: State, depth: number): QueryNode | undefined {
  const open = peek(state);
  if (depth >= MAX_QUERY_DEPTH) {
    return stop(
      state,
      problem(
        open,
        `Parentheses can be nested at most ${MAX_QUERY_DEPTH} deep. Write the query with fewer levels.`,
      ),
    );
  }
  advance(state);
  const inner = parseOr(state, depth + 1);
  if (inner === undefined) return undefined;
  const close = peek(state);
  if (close.kind !== 'close') {
    const rest = { position: open.position, length: state.input.length - open.position };
    return stop(
      state,
      problem(
        rest,
        'This "(" is never closed. Add a ")" where the group ends.',
        inner ? `${written(state, rest)})` : undefined,
      ),
    );
  }
  advance(state);
  if (!inner) {
    return stop(
      state,
      problem(
        { position: open.position, length: state.end - open.position },
        'These parentheses are empty. Put a term inside them, or remove them.',
      ),
    );
  }
  return inner;
}

/**
 * Reads one word. A term becomes a node. A `sort:` or `limit:` is kept in the state and gives
 * null, after checking that it stands where it applies to the whole query. `negated` is the
 * first `-` or `not` in front of the word, if there is one.
 */
function parseWord(
  state: State,
  token: WordToken,
  depth: number,
  negated: Token | undefined,
): QueryNode | null | undefined {
  const read = readWord(state.input, token);
  if (isProblem(read)) return stop(state, read);
  advance(state);
  if (read.kind === 'term') return read;

  const name = `${read.kind}:`;
  if (negated) {
    const flipped = (key: SortKey) => (key.descending ? key.key : `-${key.key}`);
    return stop(
      state,
      problem(
        { position: negated.position, length: state.end - negated.position },
        read.kind === 'sort'
          ? 'sort: cannot be left out with "-" or "not". To reverse an order, put the "-" in front of the key, as in sort:-priority.'
          : 'limit: cannot be left out with "-" or "not". Remove what is in front of it.',
        read.kind === 'sort' ? `sort:${read.keys.map(flipped).join(',')}` : written(state, token),
      ),
    );
  }
  if (depth > 0) {
    return stop(
      state,
      problem(
        token,
        `${name} applies to the whole query, so it cannot stand inside parentheses. Move it to the end of the query.`,
      ),
    );
  }
  if (state.split) return stop(state, problem(token, BESIDE_OR));
  if (read.kind === 'sort') {
    if (state.sort)
      return stop(
        state,
        repeated(token, name, 'List the keys in one sort:, as in sort:-priority,rank.'),
      );
    state.sort = read.keys;
  } else {
    if (state.limit !== undefined) return stop(state, repeated(token, name, 'Keep one of them.'));
    state.limit = read.value;
  }
  state.modifier ??= token;
  return null;
}

function repeated(token: Token, name: string, advice: string): QueryError {
  return problem(token, `A query can have one ${name}, and this is a second one. ${advice}`);
}

/**
 * Parses query text. Never throws: text that is not a query gives an error that says what is
 * wrong, where (`position` and `length`), and when it can tell, what to write instead.
 * An empty query is valid and matches every ticket.
 */
export function parseQuery(input: string): ParseResult {
  if (typeof input !== 'string') {
    return { ok: false, error: problem({ position: 0, length: 0 }, 'A query must be text.') };
  }
  if (input.length > MAX_QUERY_LENGTH) {
    return {
      ok: false,
      error: problem(
        { position: MAX_QUERY_LENGTH, length: input.length - MAX_QUERY_LENGTH },
        `A query can be at most ${MAX_QUERY_LENGTH} characters long, and this one has ${input.length}. Shorten it.`,
      ),
    };
  }
  const lexed = lex(input);
  if (lexed.ok === false) return lexed;
  const state: State = { input, tokens: lexed.tokens, at: 0, end: 0, split: false };
  const filter = parseOr(state, 0);
  if (filter === undefined) return { ok: false, error: state.error as QueryError };
  const token = peek(state);
  if (token.kind !== 'end') {
    return {
      ok: false,
      error: problem(token, 'This ")" has no "(" before it. Remove it, or add the "(".'),
    };
  }
  const query: { -readonly [K in keyof Query]: Query[K] } = {
    source: input,
    filter,
    sort: state.sort ?? [],
  };
  if (state.limit !== undefined) query.limit = state.limit;
  return { ok: true, query };
}

/**
 * Parses query text that is expected to be valid, for callers that would rather catch than
 * branch. Throws an `INVALID_QUERY` error whose message says what is wrong and where, and
 * whose hint carries the suggestion when there is one.
 */
export function mustParseQuery(input: string): Query {
  const result = parseQuery(input);
  if (result.ok === true) return result.query;
  const { message, position, length, suggestion } = result.error;
  const details: Record<string, unknown> = { query: input, position, length };
  let hint = 'The query language is described in docs/QUERY.md.';
  if (suggestion !== undefined) {
    details.suggestion = suggestion;
    hint = `Replace ${shown(input.slice(position, position + length))} with "${suggestion}". ${hint}`;
  }
  throw fail('INVALID_QUERY', `Query error at column ${position + 1}: ${message}`, hint, details);
}
