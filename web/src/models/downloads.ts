// Keep the small public set as source bytes. Each match owns and disposes its decoded scene.
const publicModels = new Map<string, Promise<Blob>>();
let version: string | undefined;

function modelUrl(file: string, assetVersion?: string, path = "/play/media/models/") {
  return path + file + (assetVersion ? "?v=" + encodeURIComponent(assetVersion) : "");
}

async function fetchModel(url: string, versioned: boolean) {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 60_000);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      // Workbench GLBs keep their names when rigs and skill packs change.
      // Revalidate them even when the browser considers yesterday's file fresh.
      cache: versioned ? "force-cache" : "no-cache",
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

// A stale failure must not evict a retry or a different asset revision.
export function preloadModels(models: readonly string[], assetVersion: string) {
  if (version !== assetVersion) {
    publicModels.clear();
    version = assetVersion;
  }
  return models.map((model) => {
    const url = modelUrl(model + ".glb", assetVersion);
    const cached = publicModels.get(url);
    if (cached) return cached;
    const task = fetchModel(url, true).catch((error) => {
      if (publicModels.get(url) === task) publicModels.delete(url);
      throw error;
    });
    publicModels.set(url, task);
    return task;
  });
}
