export interface GitAccess {
  mode: "strict" | "public" | "private";
  ports: number[];
  trusted: string[];
  revision: number;
  managed: boolean;
}
