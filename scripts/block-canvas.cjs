const Module = require("node:module")
const original = Module.prototype.require

Module.prototype.require = function requireWithoutCanvas(id) {
  if (id === "@napi-rs/canvas") {
    const error = new Error("Cannot find module '@napi-rs/canvas'")
    error.code = "MODULE_NOT_FOUND"
    throw error
  }
  return original.apply(this, arguments)
}
