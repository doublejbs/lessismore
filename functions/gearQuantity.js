// 여행에 담은 장비 수량(앱 레포 specs/GearQuantity.md GQ-1). 배낭 `gearQuantities` 와 공개 사본
// `gears[].quantity` 를 같은 규칙으로 읽는다. Firebase 를 import 하지 않는 순수 함수만 둔다.

const DEFAULT_QUANTITY = 1;
const MAX_QUANTITY = 99;

// 1~99 의 정수만 유효하다. 문자열 숫자를 포함한 그 밖의 값은 모두 1.
export const readQuantity = (value) =>
  Number.isInteger(value) && value >= DEFAULT_QUANTITY && value <= MAX_QUANTITY ?
    value :
    DEFAULT_QUANTITY;

// 배낭의 gearQuantities 에서 장비 하나의 수량. map 이 아니거나 키가 없으면 1.
export const readGearQuantity = (gearQuantities, gearId) => {
  const isReadable = gearQuantities !== null && typeof gearQuantities === "object" &&
    Object.hasOwn(gearQuantities, gearId);

  return isReadable ? readQuantity(gearQuantities[gearId]) : DEFAULT_QUANTITY;
};

export const hasMultiple = (quantity) => quantity > DEFAULT_QUANTITY;

// 장비에 싣는 값. 2개 이상일 때만 키가 있다(GQ-7).
export const toQuantityField = (quantity) => (hasMultiple(quantity) ? {quantity} : {});

// 0.01g 에서 반올림한다.
export const roundWeight = (grams) => Math.round(grams * 100) / 100;

// 한 개 무게(g) × 수량. 앱 getGearTotalWeight 와 같이 2개 이상이면 0.01g 에서 반올림하고 1개면 그대로다.
export const multiplyWeight = (unitWeight, quantity) => {
  const count = readQuantity(quantity);

  return hasMultiple(count) ? roundWeight(unitWeight * count) : unitWeight;
};

// 무게 없이 수량만 적는 `×3`.
export const formatQuantity = (quantity) => `×${quantity}`;

// 이미 단위가 붙은 한 개 무게 뒤에 수량을 적는 `60g × 3`.
export const formatUnitQuantity = (unitWeightText, quantity) => `${unitWeightText} × ${quantity}`;
