import { Paperwall } from './index';

// Entry point of the <script> tag bundle. Its exports become the global
// `Paperwall` object, so pages call `Paperwall.init()` directly.

export * from './index';
export const { init, autoInit } = Paperwall;
