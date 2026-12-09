export interface LoadProgress {
    phase: 'connect' | 'listing' | 'download' | 'unpack' | 'verify' | 'documents' | 'index' | 'render';
    completed?: number;
    total?: number;
    detail?: string;
}
export type ProgressReporter = (progress: LoadProgress) => void;
export const yieldForProgress = () => new Promise<void>(resolve => setTimeout(resolve, 0));
