import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MATRIX_URI_RE, matrixUriToMatrixTo, parseMatrixToUrl } from '../src/util/matrixTo.ts';

test('matrix: URIs become matrix.to links', () => {
  assert.equal(
    matrixUriToMatrixTo('matrix:u/alice:example.org'),
    'https://matrix.to/#/@alice:example.org'
  );
  assert.equal(
    matrixUriToMatrixTo('matrix:r/books:example.org'),
    'https://matrix.to/#/#books:example.org'
  );
  assert.equal(
    matrixUriToMatrixTo('matrix:roomid/abc:example.org/e/xyz?via=example.org&via=other.org'),
    'https://matrix.to/#/!abc:example.org/$xyz?via=example.org&via=other.org'
  );
  assert.equal(
    matrixUriToMatrixTo('matrix://example.org/user/%40bob%3Aexample.org'),
    'https://matrix.to/#/@bob:example.org'
  );
  assert.equal(matrixUriToMatrixTo('matrix:x/thing'), null);
  assert.equal(matrixUriToMatrixTo('https://example.org'), null);
});

test('matrix: URIs are parsed like matrix.to links', () => {
  assert.deepEqual(parseMatrixToUrl('matrix:u/alice:example.org'), {
    kind: 'user',
    userId: '@alice:example.org',
  });
  assert.deepEqual(parseMatrixToUrl('matrix:roomid/abc:example.org/e/xyz?via=example.org'), {
    kind: 'room',
    roomIdOrAlias: '!abc:example.org',
    eventId: '$xyz',
    viaServers: ['example.org'],
  });
  assert.equal(parseMatrixToUrl('matrix:nothing'), null);
});

test('room IDs without a server part are rooms', () => {
  assert.deepEqual(parseMatrixToUrl('https://matrix.to/#/!kXR4UQcNTgp2HjG/$event'), {
    kind: 'room',
    roomIdOrAlias: '!kXR4UQcNTgp2HjG',
    eventId: '$event',
    viaServers: [],
  });
  assert.equal(parseMatrixToUrl('https://matrix.to/#/#books'), null);
});

test('matrix: URIs in text leave the sentence punctuation out', () => {
  const found = (text: string) => Array.from(text.matchAll(MATRIX_URI_RE), (m) => m[0]);
  assert.deepEqual(found('Ask matrix:u/alice:example.org, or (matrix:r/books:example.org).'), [
    'matrix:u/alice:example.org',
    'matrix:r/books:example.org',
  ]);
  assert.deepEqual(found('matrix: is a scheme'), []);
});
