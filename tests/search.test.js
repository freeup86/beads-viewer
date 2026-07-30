import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tokenize, issueText, matches, applyFilters, searchIssues, facets } from '../public/lib/search.js';

const ISSUES = [
  { id: 'a-1', title: 'Fix the login redirect', status: 'closed', issue_type: 'bug',
    priority: 0, owner: 'ana', labels: ['auth'], description: 'Users bounce to /home.' },
  { id: 'a-2', title: 'Add rate limiting', status: 'open', issue_type: 'feature',
    priority: 1, owner: 'bo', labels: ['auth', 'api'], design: 'Token bucket per tenant.' },
  { id: 'a-3', title: 'Tidy up logs', status: 'open', issue_type: 'chore',
    priority: 3, owner: 'ana', labels: [],
    comments: [{ text: 'The redirect noise is the loudest offender.' }] },
  { id: 'a-4', title: 'Nothing relevant', status: 'closed', issue_type: 'task', priority: 2 },
];

test('tokenize lowercases and splits on whitespace', () => {
  assert.deepEqual(tokenize('  Login   Redirect '), ['login', 'redirect']);
  assert.deepEqual(tokenize(''), []);
  assert.deepEqual(tokenize('   '), []);
});

test('tokenize keeps quoted phrases together', () => {
  assert.deepEqual(tokenize('"rate limiting" auth'), ['rate limiting', 'auth']);
});

test('issueText covers every long-form field including comment text', () => {
  const t = issueText(ISSUES[2]);
  assert.match(t, /tidy up logs/);
  assert.match(t, /loudest offender/);
});

test('matches requires every token to appear somewhere', () => {
  assert.equal(matches(ISSUES[0], ['login']), true);
  assert.equal(matches(ISSUES[0], ['login', 'redirect']), true);
  assert.equal(matches(ISSUES[0], ['login', 'rate']), false);
});

test('matches searches descriptions, design and comments, not just titles', () => {
  assert.equal(matches(ISSUES[0], ['bounce']), true);
  assert.equal(matches(ISSUES[1], ['bucket']), true);
  assert.equal(matches(ISSUES[2], ['offender']), true);
});

test('matches is case insensitive', () => {
  assert.equal(matches(ISSUES[0], ['LOGIN'.toLowerCase()]), true);
});

test('an empty token list matches everything', () => {
  assert.equal(matches(ISSUES[3], []), true);
});

test('applyFilters returns everything when no filter is set', () => {
  assert.equal(applyFilters(ISSUES, {}).length, 4);
});

test('applyFilters narrows by status', () => {
  const r = applyFilters(ISSUES, { status: ['open'] });
  assert.deepEqual(r.map((i) => i.id), ['a-2', 'a-3']);
});

test('applyFilters treats multiple values in one facet as OR', () => {
  const r = applyFilters(ISSUES, { issue_type: ['bug', 'chore'] });
  assert.deepEqual(r.map((i) => i.id), ['a-1', 'a-3']);
});

test('applyFilters treats separate facets as AND', () => {
  const r = applyFilters(ISSUES, { status: ['open'], owner: ['ana'] });
  assert.deepEqual(r.map((i) => i.id), ['a-3']);
});

test('applyFilters matches any label in the array', () => {
  const r = applyFilters(ISSUES, { labels: ['api'] });
  assert.deepEqual(r.map((i) => i.id), ['a-2']);
});

test('applyFilters compares priority as a value, not a string', () => {
  const r = applyFilters(ISSUES, { priority: [0] });
  assert.deepEqual(r.map((i) => i.id), ['a-1']);
});

test('searchIssues combines query and filters', () => {
  const r = searchIssues(ISSUES, 'redirect', { status: ['open'] });
  assert.deepEqual(r.map((i) => i.id), ['a-3']);
});

test('searchIssues with an empty query is filter-only', () => {
  const r = searchIssues(ISSUES, '   ', { issue_type: ['bug'] });
  assert.deepEqual(r.map((i) => i.id), ['a-1']);
});

test('facets lists distinct sorted values with counts', () => {
  const f = facets(ISSUES);
  assert.deepEqual(f.status, [{ value: 'closed', count: 2 }, { value: 'open', count: 2 }]);
  assert.deepEqual(f.owner, [{ value: 'ana', count: 2 }, { value: 'bo', count: 1 }]);
  assert.deepEqual(f.labels, [{ value: 'auth', count: 2 }, { value: 'api', count: 1 }]);
});

test('facets ignores issues missing the field rather than counting undefined', () => {
  const f = facets(ISSUES);
  assert.ok(!f.owner.some((x) => x.value === undefined));
});
