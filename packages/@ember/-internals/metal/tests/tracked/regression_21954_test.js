import { AbstractTestCase, moduleFor } from 'internal-test-helpers';
import { notifyPropertyChange, tagForProperty, tracked } from '../..';
import { consumeTag, track, untrack, validateTag, valueForTag } from '@glimmer/validator';
import { DEBUG } from '@glimmer/env';

function accessorContext(name) {
  return {
    kind: 'accessor',
    name,
    static: false,
    private: false,
    addInitializer() {},
    metadata: {},
  };
}

/*
  `@tracked @inner accessor count = initial`, desugared by hand: the legacy
  decorator build cannot compile the `accessor` keyword. Decorators apply
  bottom-up, so `tracked` receives `inner`'s get/set as its target, not the
  raw private slot.
*/
function classWithStackedAccessor(inner, initial) {
  let decorated;

  class Example {
    #count = decorated.init ? decorated.init.call(this, initial) : initial;

    get rawSlot() {
      return this.#count;
    }

    static storage = {
      get() {
        return this.#count;
      },
      set(value) {
        this.#count = value;
      },
    };
  }

  let innerResult = inner(Example.storage, accessorContext('count'));
  decorated = tracked(innerResult, accessorContext('count'));

  // As stage 3 transforms do: the decorator's get/set are the prototype accessor.
  Object.defineProperty(Example.prototype, 'count', {
    configurable: true,
    enumerable: false,
    get: decorated.get,
    set: decorated.set,
  });

  return Example;
}

function classWithTrackedAccessor(initial) {
  return classWithStackedAccessor((storage) => storage, initial);
}

function classWithTrackedField(initializer, options) {
  class Example {}

  let decorator = options ? tracked(options) : tracked;
  let desc = decorator(Example.prototype, 'count', {
    configurable: true,
    enumerable: true,
    writable: true,
    initializer,
  });

  Object.defineProperty(Example.prototype, 'count', desc);

  return Example;
}

function throwsOnce(value) {
  let calls = 0;
  return function () {
    if (calls++ === 0) {
      throw new Error('not ready');
    }
    return value;
  };
}

moduleFor(
  '@tracked regressions (PR #21954)',
  class extends AbstractTestCase {
    ['@test a field initializer that throws runs again at the next read'](assert) {
      let Example = classWithTrackedField(throwsOnce(42));
      let obj = new Example();

      assert.throws(() => obj.count, /not ready/);
      assert.strictEqual(obj.count, 42, 'second read runs the initializer again');
    }

    ['@test a field initializer that throws inside an equals set runs again at the next read'](
      assert
    ) {
      let Example = classWithTrackedField(throwsOnce(42), { equals: (a, b) => a === b });
      let obj = new Example();

      assert.throws(() => (obj.count = 1), /not ready/);
      assert.strictEqual(obj.count, 42, 'read after the failed set runs the initializer again');
    }

    ['@test an inner accessor decorator sees every write as the plain value'](assert) {
      let writes = [];
      let logWrites = ({ get, set }) => ({
        get,
        set(value) {
          writes.push(value);
          set.call(this, value);
        },
      });

      let Example = classWithStackedAccessor(logWrites, 5);
      let obj = new Example();

      assert.strictEqual(obj.count, 5);
      obj.count = 50;
      assert.strictEqual(obj.count, 50);

      assert.deepEqual(writes, [50], 'inner set got exactly the user write');
      assert.strictEqual(obj.rawSlot, 50, 'private slot holds the plain value');
    }

    ['@test an inner accessor decorator that transforms writes still applies'](assert) {
      let clamp = ({ get, set }) => ({
        get,
        set(value) {
          set.call(this, Math.min(value, 10));
        },
      });

      let Example = classWithStackedAccessor(clamp, 5);
      let obj = new Example();

      assert.strictEqual(obj.count, 5);
      assert.strictEqual(obj.rawSlot, 5, 'a read does not write to the inner decorator');
      obj.count = 50;
      assert.strictEqual(obj.count, 10, 'write went through clamp');
    }

    ['@test notifyPropertyChange on an object without the accessor slot does not throw'](assert) {
      let Example = classWithTrackedAccessor(5);

      notifyPropertyChange(Example.prototype, 'count');
      notifyPropertyChange(Object.create(new Example()), 'count');
      assert.ok(true, 'no TypeError from reading the private slot');
    }
    ['@test a write invalidates a frame whose read threw in the initializer'](assert) {
      let Example = classWithTrackedField(throwsOnce(42));
      let obj = new Example();

      let tag = track(() => {
        try {
          obj.count;
        } catch {
          // the frame keeps the failed read
        }
      });
      let snapshot = valueForTag(tag);

      obj.count = 1;

      assert.notOk(validateTag(tag, snapshot), 'the frame depends on count');
    }

    ['@test a write after the registry tag was consumed asserts, also when a read made the value since'](
      assert
    ) {
      if (!DEBUG) {
        assert.expect(0);
        return;
      }

      let Example = classWithTrackedField(() => 0);
      let obj = new Example();

      expectAssertion(() => {
        track(() => {
          consumeTag(tagForProperty(obj, 'count'));
          untrack(() => obj.count);
          obj.count = 1;
        });
      }, /You attempted to update `count`/);
    }
  }
);
