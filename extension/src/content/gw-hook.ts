/**
 * Runs in the PAGE's own JavaScript world on resdex.naukri.com (before the app starts) and only LISTENS: it notes the request headers the Resdex app
 * itself uses for its own `cloudgateway-resdex` calls, and posts them to this extension's content script (gateway.js) with window.postMessage.
 * It changes nothing, blocks nothing and sends nothing anywhere. The headers stay in this browser (chrome.storage.local) and are never sent to XS-Hunt.
 */
(() => {
  const w = window as unknown as { __xsGwHook?: boolean };
  if (w.__xsGwHook) return;
  w.__xsGwHook = true;
  const GW = "/cloudgateway-resdex/";
  const post = (url: string, headers: Record<string, string>) => {
    try {
      window.postMessage({ source: "xs-gw", url, headers }, window.location.origin);
    } catch {
      /* never disturb the page */
    }
  };

  const nativeFetch = window.fetch;
  window.fetch = function (this: unknown, input: RequestInfo | URL, init?: RequestInit) {
    try {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes(GW)) {
        const h: Record<string, string> = {};
        const src = init?.headers ?? (typeof input === "object" && "headers" in input ? (input as Request).headers : undefined);
        if (src) new Headers(src as HeadersInit).forEach((v, k) => (h[k] = v));
        post(new URL(url, window.location.href).href, h);
      }
    } catch {
      /* ignore */
    }
    return nativeFetch.apply(this, [input, init] as never);
  } as typeof window.fetch;

  const open = XMLHttpRequest.prototype.open;
  const setHeader = XMLHttpRequest.prototype.setRequestHeader;
  const send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (this: XMLHttpRequest & { __xs?: { url: string; h: Record<string, string> } }, method: string, url: string | URL, ...rest: unknown[]) {
    try {
      this.__xs = { url: new URL(String(url), window.location.href).href, h: {} };
    } catch {
      this.__xs = undefined;
    }
    return (open as (...a: unknown[]) => void).apply(this, [method, url, ...rest]);
  } as typeof open;
  XMLHttpRequest.prototype.setRequestHeader = function (this: XMLHttpRequest & { __xs?: { url: string; h: Record<string, string> } }, name: string, value: string) {
    if (this.__xs) this.__xs.h[name] = value;
    return setHeader.call(this, name, value);
  };
  XMLHttpRequest.prototype.send = function (this: XMLHttpRequest & { __xs?: { url: string; h: Record<string, string> } }, body?: Document | XMLHttpRequestBodyInit | null) {
    if (this.__xs && this.__xs.url.includes(GW)) post(this.__xs.url, this.__xs.h);
    return send.call(this, body);
  };
})();
