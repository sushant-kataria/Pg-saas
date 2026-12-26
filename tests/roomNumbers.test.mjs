import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRoomNumbers } from '../lib/rooms.ts';

test('own numbering: numbers, letters and names', () => {
  assert.deepEqual(parseRoomNumbers('101, A-2\nTerrace ,'), ['101', 'A-2', 'Terrace']);
});
test('ranges fill in the rooms between', () => {
  assert.deepEqual(parseRoomNumbers('101 to 103, A-1 to A-3, 08 to 10, B1 to 2'),
    ['101', '102', '103', 'A-1', 'A-2', 'A-3', '08', '09', '10', 'B1', 'B2']);
});
test('mistakes are refused', () => {
  assert.throws(() => parseRoomNumbers('101, 101'), /twice/);
  assert.throws(() => parseRoomNumbers('110 to 101'), /Check/);
  assert.throws(() => parseRoomNumbers('A-1 to B-4'), /Check/);
  assert.throws(() => parseRoomNumbers('1 to 5000'), /200/);
});
