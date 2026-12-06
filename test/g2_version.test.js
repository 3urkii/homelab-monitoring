const test = require('node:test');
const assert = require('node:assert/strict');
const { nextVersion } = require('../tools/g2-plugin/version.js');

test('first build raises the template patch', () => {
  assert.equal(nextVersion('0.1.0', null), '0.1.1');
});

test('later builds count up from the last build', () => {
  assert.equal(nextVersion('0.1.0', '0.1.4'), '0.1.5');
  assert.equal(nextVersion('0.1.0', '0.1.9'), '0.1.10');
});

test('editing the template to a higher version takes over', () => {
  assert.equal(nextVersion('0.2.0', '0.1.7'), '0.2.1');
  assert.equal(nextVersion('1.0.0', '0.9.3'), '1.0.1');
});

test('VERSION override is used as-is when higher than the last build', () => {
  assert.equal(nextVersion('0.1.0', '0.1.3', '1.0.0'), '1.0.0');
  assert.equal(nextVersion('0.1.0', null, '0.1.0'), '0.1.0');
});

test('VERSION override that would repeat or go backwards is refused', () => {
  assert.throws(() => nextVersion('0.1.0', '0.1.3', '0.1.3'), /not higher/);
  assert.throws(() => nextVersion('0.1.0', '0.1.3', '0.1.2'), /not higher/);
});

test('malformed versions are refused', () => {
  assert.throws(() => nextVersion('0.1', null), /x\.y\.z/);
  assert.throws(() => nextVersion('0.1.0', 'v0.1.2'), /x\.y\.z/);
  assert.throws(() => nextVersion('0.1.0', null, '1.0'), /x\.y\.z/);
});
