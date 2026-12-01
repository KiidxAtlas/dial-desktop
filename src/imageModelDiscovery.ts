import { engineCall, readable } from "./engineTools";
import { imageChoices, type ImageModelsChecked, type ImageRoute, type RoleModel } from "./imageModels";

interface ImageListing { models: RoleModel[]; checked?: ImageModelsChecked }

/** Scan once on request, then combine the purpose-specific list with the regular catalog and
 * resolved route for compatibility with older engines. Keep cached choices on a scan failure. */
export async function discoverImageModels<Route extends ImageRoute = ImageRoute>(root: string, refresh = false) {
  const list = (force = false) => engineCall<ImageListing>("list_models", {
    purpose: "image", ...(force ? { refresh: true } : {}),
  }, root);
  let warning = "";
  const cached = () => list().catch(e => {
    warning ||= readable(e);
    return { models: [] } as ImageListing;
  });
  const image = refresh ? await list(true).catch(e => { warning = readable(e); return cached(); }) : await cached();
  const [route, catalog] = await Promise.all([
    engineCall<Route>("image_settings", undefined, root),
    engineCall<{ models: RoleModel[] }>("list_models", undefined, root).catch(() => ({ models: [] })),
  ]);
  return { route, rows: imageChoices(image.models ?? [], catalog.models ?? [], route), checked: image.checked, warning };
}
