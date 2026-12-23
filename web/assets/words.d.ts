import type { Board, PatchInfo, PromiseRecord, Try } from '../../src/board.js';
export const STATUS: Record<PromiseRecord['status'], [string, string]>;
export const ATTACK: Record<PromiseRecord['attack'], string>;
export function s(n: number, one: string, many?: string): string;
export function isBug(p: PromiseRecord): boolean;
export function fixOf(p: PromiseRecord): PatchInfo | undefined;
export function metric(p: PromiseRecord, t?: Try): { n: number; unit: string; say: string } | null;
export function crowdBefore(p: PromiseRecord): Try | undefined;
/** A board's promise whose patch also fixed this one. */
export function fixer(b: Board, p: PromiseRecord): PromiseRecord | undefined;
export function crowdAfter(p: PromiseRecord): Try | undefined;
export function alone(p: PromiseRecord): Try | undefined;
export function gridCols(n: number): number;
export function plainNote(p: PromiseRecord): string;
export function squares(p: PromiseRecord, t?: Try): string;
export function tally(b: Board): { bugs: number; fixed: number; broken: number; held: number; other: number; total: number };
export function headline(b: Board): { tone: 'ok' | 'bad' | 'unk'; text: string };
export function repoName(b: Board): string;
export function egress(b: Board): string;
