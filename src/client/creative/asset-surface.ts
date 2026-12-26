import { bindPagedPreview } from "../ui/paged-preview.js";
import { bindReaderMore } from "../ui/reader-toolbar.js";
import { creativeAssetDetail } from "./assets-detail.js";
import { bindAssetLink } from "./assets-link.js";
import type { Translate } from "../../shared/i18n/messages.js";
import type { CreativeAssetDetail } from "../../shared/creative/assets.js";
import { setMessageHtml } from "../i18n/index.js";
import { creativeAssetsApi } from "./assets-api.js";
export function mountAssetSurface({
  body,
  toolbar,
  t,
  value,
  contribute,
  signal,
}: {
  body: HTMLElement;
  toolbar?: HTMLElement;
  t: Translate;
  value: CreativeAssetDetail;
  contribute: boolean;
  signal: AbortSignal;
}) {
  const presentation = creativeAssetDetail(t, value, contribute, !!toolbar),
    surface = toolbar?.closest<HTMLElement>("[data-personal-reader], [data-project-asset-reader]") ?? body;
  if (toolbar) {
    setMessageHtml(toolbar, presentation.toolbar);
    const actions = toolbar.querySelector<HTMLDetailsElement>(".personal-asset-more")!;
    actions.addEventListener(
      "click",
      (event) => {
        if (
          (event.target as Element).closest(
            "[data-asset-copy],[data-asset-replace],[data-asset-trash],[data-asset-knowledge]",
          )
        ) {
          actions.open = false;
          actions.querySelector("summary")?.focus({ preventScroll: true });
        }
      },
      { signal },
    );
    bindReaderMore(toolbar, signal);
  }
  setMessageHtml(body, presentation.body);
  bindAssetLink(surface, value.asset, t, signal);
  bindPagedPreview(body, (page) => creativeAssetsApi.slidePreview(value.asset, page), t, signal);
  for (const element of body.querySelectorAll("[data-asset-native]"))
    element.addEventListener(
      "error",
      () => {
        const notice = body.querySelector<HTMLElement>("[data-asset-view-error]");
        if (notice) notice.hidden = false;
      },
      { signal },
    );
  const preview = body.querySelector("[data-asset-preview]");
  if (preview && value.previewHtml) {
    const frame = document.createElement("iframe");
    frame.className = "creative-asset-frame";
    frame.dataset.assetFrame = "";
    frame.setAttribute("sandbox", "");
    frame.referrerPolicy = "no-referrer";
    frame.title = t("creative.assetStaticPreview");
    frame.srcdoc = value.previewHtml;
    preview.append(frame);
  }

  return surface;
}
