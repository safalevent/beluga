import { BaseSequencer } from 'vitest/node';

export interface TestFile {
  readonly file: string;
  readonly shared: boolean;
}
export declare function balance<T extends TestFile>(files: readonly T[], count: number, times?: Readonly<Record<string, number>>): T[][];
export declare class BalancedSequencer extends BaseSequencer {}
