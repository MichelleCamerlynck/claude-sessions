import { parentPort, workerData } from 'worker_threads';
import { loadCache, saveCache, scanResult, scanTranscripts } from './scan';

const { dir, cacheFile } = workerData as { dir: string; cacheFile: string };

async function run(): Promise<void> {
  let lastPost = 0;
  const cache = await scanTranscripts(loadCache(cacheFile), dir, Date.now(), (done, total) => {
    const now = Date.now();
    if (now - lastPost < 200 && done < total) return;
    lastPost = now;
    parentPort?.postMessage({ type: 'progress', done, total });
  });
  saveCache(cache, cacheFile);
  parentPort?.postMessage({ type: 'done', ...scanResult(cache) });
}

run().catch((error) => parentPort?.postMessage({ type: 'error', message: (error as Error).stack ?? String(error) }));
