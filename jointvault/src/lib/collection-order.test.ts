import { describe, expect, it } from 'vitest';
import { moveCollectionPositions } from './collection-order';

const list = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];

describe('moveCollectionPositions', () => {
  it('yukarı taşır ve tüm konumları 0..n-1 normalize eder', () => {
    expect(moveCollectionPositions(list, 'b', 'up')).toEqual([
      { id: 'b', position: 0 },
      { id: 'a', position: 1 },
      { id: 'c', position: 2 },
    ]);
  });

  it('aşağı taşır', () => {
    expect(moveCollectionPositions(list, 'a', 'down')).toEqual([
      { id: 'b', position: 0 },
      { id: 'a', position: 1 },
      { id: 'c', position: 2 },
    ]);
  });

  it('sınırda ve bulunamayan kimlikte null döndürür', () => {
    expect(moveCollectionPositions(list, 'a', 'up')).toBeNull();
    expect(moveCollectionPositions(list, 'c', 'down')).toBeNull();
    expect(moveCollectionPositions(list, 'yok', 'up')).toBeNull();
  });

  it('aynı girişi değiştirmez', () => {
    moveCollectionPositions(list, 'b', 'up');
    expect(list).toEqual([{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
  });
});
