import {test} from "node:test";
import assert from "node:assert/strict";

import {
  multiplyWeight,
  readGearQuantity,
  readQuantity,
  toQuantityField,
} from "./gearQuantity.js";

const INVALID_VALUES = [undefined, null, 0, -1, 1.5, 100, NaN, Infinity, "3", true, [3], {a: 3}];

test("readQuantity: 1~99 의 정수만, 그 밖은 1", () => {
  [1, 2, 99].forEach((value) => assert.equal(readQuantity(value), value));
  INVALID_VALUES.forEach((value) => assert.equal(readQuantity(value), 1, String(value)));
});

test("readGearQuantity: 없는 키·map 이 아닌 값·상속된 키는 1", () => {
  assert.equal(readGearQuantity({a: 3}, "a"), 3);
  assert.equal(readGearQuantity({a: 3}, "b"), 1);
  assert.equal(readGearQuantity({a: "3"}, "a"), 1);
  assert.equal(readGearQuantity(Object.create({a: 3}), "a"), 1);
  assert.equal(readGearQuantity({}, "constructor"), 1);
  [undefined, null, 3, "a", true].forEach((value) =>
    assert.equal(readGearQuantity(value, "a"), 1, String(value)));
});

test("toQuantityField: 2개 이상일 때만 키가 있다", () => {
  assert.deepEqual(toQuantityField(1), {});
  assert.deepEqual(toQuantityField(2), {quantity: 2});
});

test("multiplyWeight: 이상한 수량은 1로 곱한다", () => {
  assert.equal(multiplyWeight(60, 3), 180);
  // 2개 이상이면 0.01g 에서 반올림하고, 1개면 저장된 값 그대로다.
  assert.equal(multiplyWeight(33.4, 3), 100.2);
  assert.equal(multiplyWeight(0.333, 2), 0.67);
  assert.equal(multiplyWeight(33.456, 1), 33.456);
  INVALID_VALUES.forEach((value) => assert.equal(multiplyWeight(60, value), 60, String(value)));
});
