import type { Catalog } from "../platform/api";

// Keep the small public set as source bytes. Each match owns and disposes its decoded scene.
const publicModels = new Map<string, Promise<Blob>>();
let version: string | undefined;
export let preparedGameVersion: string | undefined;

function modelUrl(file: string, assetVersion?: string, path = "/play/media/models/") {
  return path + file + (assetVersion ? "?v=" + encodeURIComponent(assetVersion) : "");
}

async function fetchModel(url: string, versioned: boolean) {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 60_000);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      cache: versioned ? "force-cache" : "default",
    });
    if (!response.ok) throw Error("模型加载失败 " + url.split("?")[0] + " HTTP " + response.status);
    return await response.blob();
  } finally {
    window.clearTimeout(timeout);
  }
}

export async function modelBytes(file: string, assetVersion?: string, path?: string) {
  const url = modelUrl(file, assetVersion, path);
  const blob = await (publicModels.get(url) ?? fetchModel(url, !!assetVersion));
  return blob.arrayBuffer();
}

export async function prepareGame(
  startup: NonNullable<Catalog["startup"]>,
  report: (completed: number, total: number) => void,
) {
  if (startup.assetVersion !== version) {
    publicModels.clear();
    preparedGameVersion = undefined;
    version = startup.assetVersion;
  }
  if (preparedGameVersion === version) return;
  const tasks: Promise<unknown>[] = [
    import("../models/index"),
    import("../generated/ltk-particles"),
  ];
  for (const model of startup.models) {
    const url = modelUrl(model + ".glb", startup.assetVersion);
    let task = publicModels.get(url);
    if (!task) {
      task = fetchModel(url, true).catch(error => {
        if (publicModels.get(url) === task) publicModels.delete(url);
        throw error;
      });
      publicModels.set(url, task);
    }
    tasks.push(task);
  }
  let completed = 0;
  report(completed, tasks.length);
  await Promise.all(tasks.map(task => task.then(() => report(++completed, tasks.length))));
  if (version === startup.assetVersion) preparedGameVersion = version;
}
