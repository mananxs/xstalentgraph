/**
 * What the recruiter must do when the extension reports that Naukri is not ready. Pure, so it is unit-tested.
 * `state` is what the extension SAW in the Resdex tab: signed_in / signed_out / captcha / expired / no_tab / unknown.
 */
export function naukriNotReadyMessage(state: string): string | null {
  switch (state) {
    case "signed_in":
      return null;
    case "captcha":
      return "Naukri is showing a security check in your Resdex tab. Solve it there yourself (XS-Hunt never solves or bypasses it), then try again.";
    case "signed_out":
      return "You are signed out of Resdex. Sign in in the Resdex tab, then try again.";
    case "expired":
      return "Your Resdex session has expired. Sign in again in the Resdex tab, then try again.";
    case "no_tab":
      return "No Resdex tab is open. Open resdex.naukri.com in the browser that has the XS-Hunt extension and sign in, then try again.";
    default:
      return "XS-Hunt cannot read your Resdex tab yet. Open or refresh a Resdex search page in the browser that has the XS-Hunt extension, wait a few seconds, then try again.";
  }
}
