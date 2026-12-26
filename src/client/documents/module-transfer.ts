/** The module map shares a single transfer with import(), without evaluating during warmup. */
export async function prepareDocumentModule(url: string): Promise<void> {
  const link = document.createElement("link");
  if (!link.relList.supports("modulepreload")) return;
  link.rel = "modulepreload";
  link.href = url;
  await new Promise<void>((resolve, reject) => {
    const finish = (error?: Error) => {
      clearTimeout(timer);
      link.remove();
      if (error) reject(error);
      else resolve();
    };
    const timer = setTimeout(() => finish(new Error("Runtime transfer timed out")), 30000);
    link.onload = () => finish();
    link.onerror = () => finish(new Error("Runtime transfer failed"));
    document.head.append(link);
  });
}
