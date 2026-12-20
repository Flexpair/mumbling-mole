/**
 * Vue stand-ins shared by the Pinia store tests.
 *
 * Store tests replace `vue` with jest.unstable_mockModule() before importing the
 * store under test. These factories hold the stubs those module mocks share.
 */
import { jest } from '@jest/globals';

/** Plain ref object exposing `.value`, without Vue's reactivity. */
export function createMockRef(value) {
  return {
    _val: value,
    get value() { return this._val; },
    set value(next) { this._val = next; },
    __v_isRef: true,
  };
}

/**
 * Vue module for stores that only need refs and synchronously evaluated effects.
 *
 * @param {object} [overrides] - Store-specific replacements for individual APIs
 * @returns {object} Module namespace for jest.unstable_mockModule('vue', ...)
 */
export function createStoreVueMock(overrides = {}) {
  return {
    ref: createMockRef,
    shallowRef: createMockRef,
    watch: jest.fn(() => jest.fn()),
    computed: (fn) => ({ value: typeof fn === 'function' ? fn() : fn.get() }),
    markRaw: (o) => o,
    nextTick: async () => {/* empty */},
    effectScope: () => ({ active: true, run: fn => fn(), stop: () => {/* empty */} }),
    getCurrentScope: () => null,
    ...overrides,
  };
}

/**
 * Remaining Vue APIs that Pinia uses when a store runs outside a component.
 * Callers add their own ref, watch, computed, nextTick, markRaw and onWatcherCleanup.
 *
 * @returns {object} Partial module namespace for jest.unstable_mockModule('vue', ...)
 */
export function createVueApiStubs() {
  return {
    reactive: (o) => {
      // Simple proxy to handle ref unwrapping for Pinia
      return new Proxy(o, {
        get(target, prop, receiver) {
          const val = target[prop];
          return (val?.__v_isRef) ? val.value : val;
        },
        set(target, prop, value, receiver) {
          const current = target[prop];
          if (current?.__v_isRef) {
            current.value = value;
          } else {
            target[prop] = value;
          }
          return true;
        }
      });
    },
    effectScope: () => ({ active: true, run: fn => fn(), stop: () => {/* empty */} }),
    getCurrentScope: () => null,
    onScopeDispose: () => {/* empty */},
    toRaw: (o) => o,
    isRef: (r) => r?.__v_isRef === true,
    toRef: (o, k) => ({ get value() { return o[k]; }, set value(v) { o[k] = v; }, __v_isRef: true }),
    toRefs: (o) => {
      const ret = {};
      for (const k in o) ret[k] = { get value() { return o[k]; }, set value(v) { o[k] = v; }, __v_isRef: true };
      return ret;
    },
    inject: () => {/* empty */},
    provide: () => {/* empty */},
    getCurrentInstance: () => null,
    hasInjectionContext: () => false,
    isReactive: () => false,
    isReadonly: (r) => r?.__v_isReadonly === true,
    isShallow: (r) => r?.__v_isShallow === true,
    shallowRef: (v) => ({ value: v, __v_isRef: true, __v_isShallow: true }),
    unref: (r) => r?.__v_isRef ? r.value : r,
    triggerRef: () => {/* empty */},
    customRef: (factory) => {
      const { get, set } = factory(() => {}, () => {});
      return { get value() { return get(); }, set value(v) { set(v); }, __v_isRef: true };
    },
  };
}
