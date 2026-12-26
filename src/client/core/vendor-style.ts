export function requireVendorStyle(href: "/vendor/xterm/xterm.css" | "/vendor/katex/katex.min.css") {
  if (typeof document === "undefined" || document.querySelector(`link[href="${href}"]`)) return;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = href;
  link.onerror = () => link.remove();
  document.head.append(link);
}
