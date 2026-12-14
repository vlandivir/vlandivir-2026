import { useCallback, useEffect, useRef, useState } from 'react';
import {
  attachmentJob,
  uploadAttachmentJob,
  type AttachmentAPI,
  type AttachmentUploadJob,
  type UploadProgress,
} from './attachment-upload';

type UploadState = {
  status: 'idle' | 'busy' | 'failed' | 'cancelled' | 'done';
  progress?: UploadProgress;
  error?: string;
};
export function useAttachmentUpload(
  api: AttachmentAPI,
  contextKey: string | null,
) {
  const [state, setState] = useState<UploadState>({ status: 'idle' });
  const jobs = useRef<AttachmentUploadJob[]>([]);
  const target = useRef<string | null>(null);
  const controller = useRef<AbortController>();
  const generation = useRef(0);
  const reset = useCallback(() => {
    generation.current++;
    controller.current?.abort();
    controller.current = undefined;
    jobs.current = [];
    target.current = null;
    setState({ status: 'idle' });
  }, []);
  useEffect(() => {
    reset();
    return () => {
      generation.current++;
      controller.current?.abort();
    };
  }, [contextKey, reset]);

  const run = async (): Promise<boolean> => {
    if (!target.current || controller.current) return false;
    const version = ++generation.current;
    const abort = new AbortController();
    controller.current = abort;
    setState({ status: 'busy' });
    try {
      for (const job of jobs.current) {
        await uploadAttachmentJob(
          job,
          target.current,
          api,
          abort.signal,
          (progress) => {
            if (generation.current === version)
              setState({ status: 'busy', progress });
          },
        );
      }
      if (generation.current !== version) return false;
      setState({ status: 'done' });
      return true;
    } catch (error) {
      if (generation.current === version)
        setState((previous) => ({
          progress: previous.progress,
          ...(abort.signal.aborted
            ? { status: 'cancelled' as const }
            : {
                status: 'failed' as const,
                error:
                  error instanceof Error
                    ? error.message
                    : 'Не удалось прикрепить файл',
              }),
        }));
      return false;
    } finally {
      if (generation.current === version) controller.current = undefined;
    }
  };
  const start = async (taskId: string, files: File[]) => {
    if (controller.current) return false;
    jobs.current = files.map(attachmentJob);
    target.current = taskId;
    return run();
  };
  const cancel = () => {
    controller.current?.abort();
  };
  return {
    state,
    start,
    retry: run,
    cancel,
    reset,
    busy: state.status === 'busy',
    canRetry:
      jobs.current.some((job) => !job.completed) && state.status !== 'busy',
  };
}
