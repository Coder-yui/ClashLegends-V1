import { TextureLoader, type Texture } from "three";
import arrival from "../../pantheon-arrival-assets.json" with { type: "json" };

// The arrival meshes and particles use different sampler and colour-space settings.
const sharedPaths = new Set([arrival.files.color, arrival.files.stars]);
const sources = new Map<string, Promise<Texture>>();
const loader = new TextureLoader();

export function loadEffectTexture(path: string) {
  const url = "/play/media/" + path;
  if (!sharedPaths.has(path)) return loader.loadAsync(url);
  let source = sources.get(path);
  if (!source) {
    source = loader.loadAsync(url).catch(error => {
      sources.delete(path);
      throw error;
    });
    sources.set(path, source);
  }
  return source.then(texture => texture.clone());
}
