// The roadmap's release band warms the chart library as it renders: when no
// `window.uPlot` is present, public/app.js's `loadUplot` appends the vendored
// script and stylesheet, and happy-dom fetches the stylesheet from
// `http://localhost/vendor/…` — a real network request to port 80. An
// in-process stand-in, installed after the DOM is registered and before
// public/app.js is evaluated, satisfies that load so nothing reaches the
// network.
//
// The stand-in draws nothing: a pane that draws its chart with it finds no
// `paths` on it and states the chart unavailable, as it does when the library
// fails to load.

/** Installs the in-process chart library on the registered window. */
export function installChartLibraryFake(): void {
  (window as unknown as { uPlot: () => void }).uPlot = function chartLibraryFake(): void {};
}
