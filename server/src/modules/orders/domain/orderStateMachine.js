/**
 * Pure domain logic - no Express, no Mongo. Trivial to unit test and to reason about.
 *
 *            pay              ship             deliver
 *  PENDING ───────► CONFIRMED ───────► SHIPPED ─────────► DELIVERED
 *     │                 │
 *     │ cancel/expire   │ cancel
 *     ▼                 ▼
 *  CANCELLED ◄──────────┘
 *
 * Inventory side effect of each transition:
 *   (create)            -> reserve   (reserved += qty)
 *   cancel / expire     -> release   (reserved -= qty)
 *   ship                -> ship      (reserved -= qty, onHand -= qty)
 *   pay, deliver        -> none
 */
export const ORDER_STATUS = Object.freeze({
  PENDING: 'PENDING',
  CONFIRMED: 'CONFIRMED',
  SHIPPED: 'SHIPPED',
  DELIVERED: 'DELIVERED',
  CANCELLED: 'CANCELLED',
});

export const ORDER_ACTIONS = Object.freeze(['pay', 'ship', 'deliver', 'cancel', 'expire']);

export const INVENTORY_EFFECT = Object.freeze({ NONE: 'NONE', RELEASE: 'RELEASE', SHIP: 'SHIP' });

const S = ORDER_STATUS;

const TRANSITIONS = Object.freeze({
  [S.PENDING]: {
    pay: { to: S.CONFIRMED, effect: INVENTORY_EFFECT.NONE },
    cancel: { to: S.CANCELLED, effect: INVENTORY_EFFECT.RELEASE },
    expire: { to: S.CANCELLED, effect: INVENTORY_EFFECT.RELEASE },
  },
  [S.CONFIRMED]: {
    ship: { to: S.SHIPPED, effect: INVENTORY_EFFECT.SHIP },
    cancel: { to: S.CANCELLED, effect: INVENTORY_EFFECT.RELEASE },
  },
  [S.SHIPPED]: {
    deliver: { to: S.DELIVERED, effect: INVENTORY_EFFECT.NONE },
  },
  [S.DELIVERED]: {},
  [S.CANCELLED]: {},
});

/** The status an action leads to, regardless of the current state (used for idempotent no-ops). */
const TARGET_OF_ACTION = Object.freeze({
  pay: S.CONFIRMED,
  ship: S.SHIPPED,
  deliver: S.DELIVERED,
  cancel: S.CANCELLED,
  expire: S.CANCELLED,
});

/**
 * Decide what applying `action` to an order in `status` means.
 * @returns {{ type: 'TRANSITION', from, to, effect } | { type: 'NOOP', status } | { type: 'INVALID', from, action }}
 *
 * NOOP = the order is already in the state this action would produce
 * (e.g. a client retries "pay" after a timeout). Returning success instead of
 * an error makes state-changing endpoints naturally idempotent.
 */
export function planTransition(status, action) {
  if (!ORDER_ACTIONS.includes(action)) return { type: 'INVALID', from: status, action };
  const rule = TRANSITIONS[status]?.[action];
  if (rule) return { type: 'TRANSITION', from: status, to: rule.to, effect: rule.effect };
  if (TARGET_OF_ACTION[action] === status) return { type: 'NOOP', status };
  return { type: 'INVALID', from: status, action };
}

export function allowedActions(status) {
  return Object.keys(TRANSITIONS[status] ?? {}).filter((a) => a !== 'expire'); // expire is system-only
}

export const isTerminal = (status) => Object.keys(TRANSITIONS[status] ?? {}).length === 0;
