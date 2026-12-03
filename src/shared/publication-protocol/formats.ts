export const PUBLICATION_FORMATS = ["html", "plain", "x-post", "x-thread", "x-article", "wechat", "toutiao"] as const;
export type PublicationFormat = (typeof PUBLICATION_FORMATS)[number];
