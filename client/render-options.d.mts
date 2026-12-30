type RenderLocation = Pick<Location, "hostname"|"search"> & Partial<Pick<Location,"origin">>;
export const RENDER_ORIGIN: string;
export function publicRenderer(url:RenderLocation|undefined): boolean;
export function sightProfile(url:RenderLocation|undefined): "standard"|"campus"|"long"|"horizon"|"clear"|"clear-clip";
export function renderOption(url:RenderLocation|undefined,name:"pbrReuse"|"speed60"): boolean;
