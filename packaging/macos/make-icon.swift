// Makes the app icon: the Jarvis portrait in the macOS icon tile (an 824-point rounded square on a
// 1024-point canvas). usage: swift make-icon.swift <portrait image> <out.png>
import AppKit

let args = CommandLine.arguments
guard args.count == 3, let portrait = NSImage(contentsOfFile: args[1]) else {
    FileHandle.standardError.write(Data("usage: swift make-icon.swift <portrait image> <out.png>\n".utf8))
    exit(1)
}
guard let canvas = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 1024, pixelsHigh: 1024, bitsPerSample: 8,
                                    samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
                                    bytesPerRow: 0, bitsPerPixel: 0) else { exit(1) }
canvas.size = NSSize(width: 1024, height: 1024)
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: canvas)
let tile = NSRect(x: 100, y: 100, width: 824, height: 824)
let shape = NSBezierPath(roundedRect: tile, xRadius: 185, yRadius: 185)
NSColor(srgbRed: 0.02, green: 0.06, blue: 0.13, alpha: 1).setFill()
shape.fill()
shape.addClip()
// A square around the head: 86 % of the picture's width, starting 3 % below its top edge.
let w = portrait.size.width, h = portrait.size.height
let side = min(w, h) * 0.86
let crop = NSRect(x: (w - side) / 2, y: h - h * 0.03 - side, width: side, height: side)
portrait.draw(in: tile, from: crop, operation: .sourceOver, fraction: 1)
NSGraphicsContext.restoreGraphicsState()
guard let png = canvas.representation(using: .png, properties: [:]) else { exit(1) }
try png.write(to: URL(fileURLWithPath: args[2]))
