import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { takeGoogleRedirect } from "./lib/google";
import "@fontsource/ubuntu/400.css";
import "@fontsource/ubuntu/400-italic.css";
import "@fontsource/ubuntu/500.css";
import "@fontsource/ubuntu/700.css";
import "@fontsource/ubuntu-mono/400.css";
import "./styles.css";

// Before routing: a return from Google sign-in carries the token in the address fragment.
const googleReturn = takeGoogleRedirect();

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App googleReturn={googleReturn} />
    </StrictMode>,
  );
}
