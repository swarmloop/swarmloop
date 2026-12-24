import { describe, expect, it } from 'vitest';
import { fileUrl, isShownImage } from './file-url';

describe('file-url', () => {
  it('puts the route path behind the dashboard proxy', () => {
    expect(fileUrl('/files/run-1/images/plan/1/drawing-home-1440x900.png')).toBe(
      '/swarmloop-api/files/run-1/images/plan/1/drawing-home-1440x900.png',
    );
  });

  it('counts only png, jpeg, gif and webp as images', () => {
    expect(['a.png', 'a.JPG', 'a.jpeg', 'a.gif', 'a.webp'].map(isShownImage)).toEqual([true, true, true, true, true]);
    expect(['a.svg', 'a.pdf', 'png', 'a.png.txt'].map(isShownImage)).toEqual([false, false, false, false]);
  });
});
