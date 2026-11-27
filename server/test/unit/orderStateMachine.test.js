import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  planTransition,
  allowedActions,
  isTerminal,
  ORDER_STATUS as S,
  INVENTORY_EFFECT as E,
} from '../../src/modules/orders/domain/orderStateMachine.js';

describe('order state machine', () => {
  const valid = [
    [S.PENDING, 'pay', S.CONFIRMED, E.NONE],
    [S.PENDING, 'cancel', S.CANCELLED, E.RELEASE],
    [S.PENDING, 'expire', S.CANCELLED, E.RELEASE],
    [S.CONFIRMED, 'ship', S.SHIPPED, E.SHIP],
    [S.CONFIRMED, 'cancel', S.CANCELLED, E.RELEASE],
    [S.SHIPPED, 'deliver', S.DELIVERED, E.NONE],
  ];

  for (const [from, action, to, effect] of valid) {
    test(`${from} --${action}--> ${to} (${effect})`, () => {
      assert.deepEqual(planTransition(from, action), { type: 'TRANSITION', from, to, effect });
    });
  }

  test('repeating an action that already happened is a NOOP (idempotent retries)', () => {
    assert.deepEqual(planTransition(S.CONFIRMED, 'pay'), { type: 'NOOP', status: S.CONFIRMED });
    assert.deepEqual(planTransition(S.CANCELLED, 'cancel'), { type: 'NOOP', status: S.CANCELLED });
    assert.deepEqual(planTransition(S.CANCELLED, 'expire'), { type: 'NOOP', status: S.CANCELLED });
    assert.deepEqual(planTransition(S.SHIPPED, 'ship'), { type: 'NOOP', status: S.SHIPPED });
  });

  test('illegal transitions are rejected', () => {
    for (const [from, action] of [
      [S.PENDING, 'ship'],
      [S.PENDING, 'deliver'],
      [S.SHIPPED, 'cancel'], // goods already left the warehouse
      [S.DELIVERED, 'cancel'],
      [S.CANCELLED, 'pay'], // stock was released - paying would oversell
      [S.CONFIRMED, 'expire'], // paid orders never expire
    ]) {
      assert.equal(planTransition(from, action).type, 'INVALID', `${from} + ${action}`);
    }
  });

  test('unknown actions are rejected', () => {
    assert.equal(planTransition(S.PENDING, 'refund').type, 'INVALID');
  });

  test('allowedActions hides the system-only expire action', () => {
    assert.deepEqual(allowedActions(S.PENDING), ['pay', 'cancel']);
    assert.deepEqual(allowedActions(S.CONFIRMED), ['ship', 'cancel']);
    assert.deepEqual(allowedActions(S.DELIVERED), []);
  });

  test('terminal states', () => {
    assert.equal(isTerminal(S.DELIVERED), true);
    assert.equal(isTerminal(S.CANCELLED), true);
    assert.equal(isTerminal(S.PENDING), false);
  });
});
