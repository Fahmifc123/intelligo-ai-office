import { describe, expect, it } from 'vitest';
import { pickProp } from '../components/office/scene/props';

describe('office character props', () => {
  it('shows a laptop while working and notes in a meeting', () => {
    expect(pickProp('working', 'Menulis caption', 'socmed')).toBe('laptop');
    expect(pickProp('meeting', 'Rapat mingguan', 'socmed')).toBe('notes');
    expect(pickProp('reviewing', 'Mereview', 'manager')).toBe('none');
  });

  it('reads the relaxed prop from the status text', () => {
    expect(pickProp('break', 'Ngopi dulu', 'a')).toBe('coffee');
    expect(pickProp('idle', 'Main game sebentar', 'a')).toBe('game');
    expect(pickProp('idle', 'Dengerin musik', 'a')).toBe('music');
    expect(pickProp('idle', 'Stretching', 'a')).toBe('stretch');
    expect(pickProp('break', 'Ngemil sebentar', 'a')).toBe('snack');
    expect(pickProp('idle', 'Scroll HP', 'a')).toBe('phone');
  });

  it('falls back to a stable choice per agent', () => {
    const first = pickProp('idle', 'Jalan-jalan bentar', 'designer');
    expect(pickProp('idle', 'Jalan-jalan bentar', 'designer')).toBe(first);
    expect(first).not.toBe('laptop');
  });
});
