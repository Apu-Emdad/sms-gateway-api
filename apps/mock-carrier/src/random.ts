// a random number from min (included) to max (not included)
export const randomBetween = (min: number, max: number) =>
  min + Math.random() * (max - min);
