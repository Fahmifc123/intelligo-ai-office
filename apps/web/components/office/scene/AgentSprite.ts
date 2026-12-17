import type { AgentActivity, Appearance, Point } from '@intelligo/shared';
import { Circle, Container, Graphics } from 'pixi.js';
import { iso } from './iso';
import { pickProp, type Prop } from './props';
import { findPath, type NavGrid } from './pathfinding';
import type { SpotAssignment } from './spots';
import type { Theme } from './theme';

/** Walking speed in tiles per second (prototype: 2.3). */
export const WALK_SPEED = 2.3;
const LEG_COLOR = '#273352';
/** Redraws per second while a prop animates (typing, steam, blinking screens). */
const PROP_FPS = 8;

export interface AgentVisual {
  id: string;
  name: string;
  role: string;
  deskId: string;
  appearance: Appearance;
}

/** One office character: follows A* paths, sits, and shows activity props. */
export class AgentSprite extends Container {
  readonly agent: AgentVisual;
  private readonly body = new Graphics();
  private pos: Point;
  private path: Point[] = [];
  private step = Math.random() * 6;
  private seated: boolean;
  private assignmentKey: string | null = null;
  private targetSeated = false;
  private activity: AgentActivity = 'working';
  private statusText = '';
  private prop: Prop = 'laptop';
  private clock = Math.random() * 10;
  private frameTimer = 0;
  private highlighted = false;
  private dirty = true;
  private theme: Theme;

  constructor(agent: AgentVisual, start: Point, theme: Theme) {
    super();
    this.agent = agent;
    this.pos = [...start];
    this.seated = true;
    this.theme = theme;
    this.addChild(this.body);
    this.eventMode = 'static';
    this.cursor = 'pointer';
    this.hitArea = new Circle(0, -20, 18);
    this.syncPosition();
  }

  get point(): Point {
    return this.pos;
  }

  get isWalking(): boolean {
    return this.path.length > 0;
  }

  get isSeated(): boolean {
    return this.seated;
  }

  get currentActivity(): AgentActivity {
    return this.activity;
  }

  /** Head position relative to the sprite, for placing the status bubble. */
  get headOffset(): number {
    return this.seated ? -35 : -40;
  }

  setTheme(theme: Theme): void {
    this.theme = theme;
    this.dirty = true;
  }

  setHighlighted(on: boolean): void {
    if (on === this.highlighted) return;
    this.highlighted = on;
    this.dirty = true;
  }

  setActivity(activity: AgentActivity, statusText = this.statusText): void {
    if (activity === this.activity && statusText === this.statusText) return;
    this.activity = activity;
    this.statusText = statusText;
    this.prop = pickProp(activity, statusText, this.agent.id);
    this.dirty = true;
  }

  get currentProp(): Prop {
    return this.prop;
  }

  /** Walks to a new spot; ignored if the spot did not change. */
  moveTo(grid: NavGrid, assignment: SpotAssignment): void {
    const end = this.path.at(-1) ?? this.pos;
    const samePoint = end[0] === assignment.point[0] && end[1] === assignment.point[1];
    this.targetSeated = assignment.seated;
    if (assignment.key === this.assignmentKey && samePoint) {
      if (!this.isWalking && this.seated !== assignment.seated) {
        this.seated = assignment.seated;
        this.dirty = true;
      }
      return;
    }
    this.assignmentKey = assignment.key;
    const atTarget =
      Math.hypot(this.pos[0] - assignment.point[0], this.pos[1] - assignment.point[1]) < 0.01;
    if (atTarget) {
      this.path = [];
      this.seated = assignment.seated;
    } else {
      this.path = findPath(grid, this.pos, assignment.point);
      this.seated = false;
    }
    this.dirty = true;
  }

  /** Places the character without walking (first render). */
  teleport(assignment: SpotAssignment): void {
    this.assignmentKey = assignment.key;
    this.pos = [...assignment.point];
    this.path = [];
    this.seated = assignment.seated;
    this.targetSeated = assignment.seated;
    this.syncPosition();
    this.dirty = true;
  }

  update(dt: number): void {
    this.clock += dt;
    if (this.path.length === 0 && this.prop !== 'none') {
      this.frameTimer += dt;
      if (this.frameTimer >= 1 / PROP_FPS) {
        this.frameTimer = 0;
        this.dirty = true;
      }
    }
    if (this.path.length > 0) {
      let budget = WALK_SPEED * dt;
      this.step += dt * 6;
      while (budget > 0) {
        const target = this.path[0];
        if (!target) break;
        const dx = target[0] - this.pos[0];
        const dy = target[1] - this.pos[1];
        const dist = Math.hypot(dx, dy);
        if (dist <= budget) {
          this.pos = [target[0], target[1]];
          this.path.shift();
          budget -= dist;
        } else {
          this.pos = [this.pos[0] + (dx / dist) * budget, this.pos[1] + (dy / dist) * budget];
          budget = 0;
        }
      }
      if (this.path.length === 0) this.seated = this.targetSeated;
      this.syncPosition();
      this.dirty = true;
    }
    if (this.dirty) {
      this.draw();
      this.dirty = false;
    }
  }

  /** Activity props, animated from `clock` (seconds). */
  private drawProp(g: Graphics, base: number): void {
    const theme = this.theme;
    const t = this.clock;
    const { skin } = this.agent.appearance;
    switch (this.prop) {
      case 'laptop': {
        // Small laptop on the lap, lid facing us, screen glow pulsing on the face, hands typing.
        const glow = 0.25 + 0.2 * Math.sin(t * 3);
        g.circle(0, base - 30, 7).fill({ color: theme.screen, alpha: glow * 0.6 });
        g.poly([-7, base - 9, 7, base - 9, 8, base - 7, -8, base - 7]).fill(theme.muted);
        g.roundRect(-6, base - 16, 12, 7.5, 1.2).fill(theme.navy);
        g.circle(0, base - 12.5, 1).fill(theme.accent);
        const tap = Math.sin(t * 14) > 0 ? 1 : 0;
        g.circle(-6.5, base - 9 - tap, 1.8).fill(skin);
        g.circle(6.5, base - 9 - (1 - tap), 1.8).fill(skin);
        break;
      }
      case 'coffee': {
        const lift = Math.sin(t * 0.8) > 0.6 ? 6 : 0;
        g.roundRect(7, base - 19 - lift, 5, 6, 1)
          .fill(theme.surface)
          .stroke({ width: 1, color: theme.ink });
        for (let i = 0; i < 2; i += 1) {
          const rise = ((t * 0.9 + i * 0.5) % 1) * 7;
          g.circle(9.5 + Math.sin(t * 3 + i) * 1.2, base - 21 - lift - rise, 1.1).fill({
            color: theme.muted,
            alpha: 1 - rise / 7,
          });
        }
        break;
      }
      case 'game': {
        // Handheld console with a blinking screen.
        g.roundRect(-8, base - 17, 16, 8, 3).fill(theme.navy);
        g.roundRect(-3.5, base - 16, 7, 6, 1).fill(Math.sin(t * 6) > 0 ? theme.ok : theme.accent);
        g.circle(-6, base - 13, 1.1).fill(theme.warn);
        g.circle(6, base - 13, 1.1).fill(theme.meet);
        g.circle(-8, base - 12 + Math.sin(t * 10), 2).fill(skin);
        g.circle(8, base - 12 + Math.cos(t * 10), 2).fill(skin);
        break;
      }
      case 'music': {
        // Headphones and floating notes, head bobbing to the beat.
        const nod = Math.sin(t * 5) * 0.8;
        g.arc(0, base - 32 + nod, 8, Math.PI, Math.PI * 2).stroke({ width: 2, color: theme.ink });
        g.roundRect(-9.5, base - 33 + nod, 3.5, 5, 1).fill(theme.accent);
        g.roundRect(6, base - 33 + nod, 3.5, 5, 1).fill(theme.accent);
        const rise = (t * 0.7) % 1;
        g.circle(12 + rise * 3, base - 36 - rise * 10, 1.4).fill({
          color: theme.accent,
          alpha: 1 - rise,
        });
        g.rect(13 + rise * 3, base - 41 - rise * 10, 0.9, 5).fill({
          color: theme.accent,
          alpha: 1 - rise,
        });
        break;
      }
      case 'stretch': {
        // Arms up, alternating.
        const left = Math.sin(t * 2) * 3;
        g.rect(-10, base - 37 + left, 3, 13).fill(this.agent.appearance.shirt);
        g.rect(7, base - 37 - left, 3, 13).fill(this.agent.appearance.shirt);
        g.circle(-8.5, base - 38 + left, 2).fill(skin);
        g.circle(8.5, base - 38 - left, 2).fill(skin);
        break;
      }
      case 'snack': {
        const bite = Math.sin(t * 2.5) > 0.7 ? 5 : 0;
        g.poly([
          6,
          base - 13 - bite,
          13,
          base - 13 - bite,
          11,
          base - 19 - bite,
          8,
          base - 19 - bite,
        ]).fill(theme.warn);
        g.circle(9.5, base - 20 - bite, 1.3).fill(theme['desk-top']);
        break;
      }
      case 'phone': {
        g.roundRect(6, base - 22, 5, 8, 1).fill(theme.ink);
        g.rect(7, base - 21, 3, 5.5).fill({
          color: theme.screen,
          alpha: 0.6 + 0.3 * Math.sin(t * 4),
        });
        if (Math.sin(t * 1.3) > 0.5) {
          g.roundRect(9, base - 34, 9, 6, 2)
            .fill(theme.surface)
            .stroke({ width: 0.8, color: theme.muted });
          for (let i = 0; i < 3; i += 1) g.circle(11.5 + i * 2, base - 31, 0.7).fill(theme.ink);
        }
        break;
      }
      case 'notes': {
        g.roundRect(5, base - 20, 7, 9, 1)
          .fill(theme.surface)
          .stroke({ width: 1, color: theme.muted });
        g.rect(6.5, base - 18, 4, 0.8).fill(theme.muted);
        g.rect(6.5, base - 16, 4 * Math.abs(Math.sin(t)), 0.8).fill(theme.accent);
        break;
      }
      case 'none':
        break;
    }
  }

  private syncPosition(): void {
    const p = iso(this.pos[0], this.pos[1]);
    this.position.set(p.x, p.y);
    this.zIndex = this.pos[0] + this.pos[1] + 0.01;
  }

  private draw(): void {
    const g = this.body;
    const theme = this.theme;
    const { shirt, hair, skin } = this.agent.appearance;
    const walking = this.path.length > 0;
    const bob = walking ? Math.abs(Math.sin(this.step * 2)) * 2.2 : 0;
    const sit = this.seated ? 5 : 0;
    const base = -bob + sit;
    g.clear();
    g.ellipse(0, 0, 10, 4.5).fill(theme.shadow);
    if (this.highlighted) g.ellipse(0, 0, 14, 6.5).stroke({ width: 2, color: theme.accent });
    if (!this.seated) {
      const swing = walking ? Math.sin(this.step * 2) * 2.5 : 0;
      g.rect(-5 + swing, base - 10, 4, 10).fill(LEG_COLOR);
      g.rect(1 - swing, base - 10, 4, 10).fill(LEG_COLOR);
    }
    g.roundRect(-8, base - 25, 16, 16, 5).fill(shirt);
    g.circle(0, base - 31, 6.5).fill(skin);
    g.arc(0, base - 32.5, 6.8, Math.PI * 1.05, Math.PI * 1.95).fill(hair);

    const arrived = !walking;
    if (arrived) this.drawProp(g, base);
    if (arrived && this.activity === 'reviewing') {
      // Magnifying glass.
      g.circle(12, base - 33, 4).stroke({ width: 1.6, color: theme.accent });
      g.moveTo(9.5, base - 30)
        .lineTo(6.5, base - 26)
        .stroke({ width: 2, color: theme.accent });
    }
  }
}
