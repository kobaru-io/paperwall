// The extension runs in the browser, where `process` does not exist. esbuild
// replaces `process.env.NODE_ENV` with a string literal at build time (see
// build.ts), and Vitest provides it in tests. Declare only that value instead
// of loading the Node.js types into browser code.
declare const process: {
  readonly env: {
    readonly NODE_ENV?: string;
  };
};
