// calendar-export: every event calendar the Calendar app has (iCloud, Google, Exchange,
// subscriptions) → one JSON file for the dashboard's /calendar page. Read-only.
//
// Exports titles, times, location, URL, availability. Never notes, attendees, organiser or
// alarms. Prints counts only (no titles) so logs stay free of calendar content.
//
// Usage: calendar-export [--out PATH | --stdout] [--config PATH] [--list-calendars]
//                        [--days-back N] [--days-ahead N] [--then CMD ARGS...]
//   --then: after a successful write, exec CMD with CALENDAR_EXPORT_FILE=<out> (launchd runs
//           this binary directly, so the Calendars grant is its own, then hands over to the
//           push script).
import AppKit
import Darwin
import EventKit
import Foundation

let home = FileManager.default.homeDirectoryForCurrentUser.path
let exportDir = "\(home)/.calendar-export"

func fail(_ msg: String, _ code: Int32 = 1) -> Never {
    FileHandle.standardError.write(Data("calendar-export: \(msg)\n".utf8))
    exit(code)
}

func note(_ msg: String) {
    FileHandle.standardError.write(Data("\(msg)\n".utf8))
}

// MARK: - Arguments

struct Options {
    var out = "\(exportDir)/events.json"
    var config = "\(exportDir)/config.json"
    var stdout = false
    var listCalendars = false
    var daysBack = 7
    var daysAhead = 90
    var then: [String] = []
}

func parseArgs() -> Options {
    var o = Options()
    var args = Array(CommandLine.arguments.dropFirst())
    func value(_ flag: String) -> String {
        guard !args.isEmpty else { fail("\(flag) needs a value", 64) }
        return args.removeFirst()
    }
    while !args.isEmpty {
        let a = args.removeFirst()
        switch a {
        case "--out": o.out = value(a)
        case "--config": o.config = value(a)
        case "--stdout": o.stdout = true
        case "--list-calendars": o.listCalendars = true
        case "--days-back": o.daysBack = Int(value(a)) ?? -1
        case "--days-ahead": o.daysAhead = Int(value(a)) ?? -1
        case "--then": o.then = args; args = []
        case "-h", "--help":
            print("usage: calendar-export [--out PATH | --stdout] [--config PATH] [--list-calendars] [--days-back N] [--days-ahead N] [--then CMD ARGS...]")
            exit(0)
        default: fail("unknown argument \(a)", 64)
        }
    }
    if o.daysBack < 0 || o.daysAhead < 1 || o.daysBack + o.daysAhead > 1400 {
        fail("--days-back/--days-ahead out of range", 64)
    }
    if o.then.isEmpty && CommandLine.arguments.contains("--then") { fail("--then needs a command", 64) }
    return o
}

// MARK: - TCC responsibility

// Run from a terminal (or an app's shell), macOS attributes Calendars access to that app, so
// granting the prompt would give the terminal full calendar access. Respawn ourselves with
// responsibility disclaimed so the grant belongs to this binary, as it does under launchd.
// Uses the same private libsystem call as Chromium and Qt; silently skipped if missing.
func disclaimResponsibility() {
    if getenv("CALENDAR_EXPORT_DISCLAIMED") != nil || getppid() == 1 { return }
    typealias SetDisclaim = @convention(c) (UnsafeMutablePointer<posix_spawnattr_t?>, Int32) -> Int32
    guard let sym = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "responsibility_spawnattrs_setdisclaim") else { return }
    let setDisclaim = unsafeBitCast(sym, to: SetDisclaim.self)

    var path = [CChar](repeating: 0, count: Int(MAXPATHLEN))
    var size = UInt32(path.count)
    guard _NSGetExecutablePath(&path, &size) == 0 else { return }

    var attr: posix_spawnattr_t?
    posix_spawnattr_init(&attr)
    defer { posix_spawnattr_destroy(&attr) }
    guard setDisclaim(&attr, 1) == 0 else { return }

    setenv("CALENDAR_EXPORT_DISCLAIMED", "1", 1)
    var pid: pid_t = 0
    let rc = posix_spawn(&pid, path, nil, &attr, CommandLine.unsafeArgv, environ)
    guard rc == 0 else { unsetenv("CALENDAR_EXPORT_DISCLAIMED"); return }
    var status: Int32 = 0
    while waitpid(pid, &status, 0) < 0 && errno == EINTR {}
    let sig = status & 0x7f
    exit(sig == 0 ? (status >> 8) & 0xff : 128 + sig)
}

// MARK: - Config (~/.calendar-export/config.json)

// Calendars match by identifier, by title, or by "account/title" (titles repeat across accounts).
//   include: only these (default: all), exclude: never these, rename: { match: "shown name" }
struct Config: Decodable {
    var include: [String]?
    var exclude: [String]?
    var rename: [String: String]?
}

func loadConfig(_ path: String) -> Config {
    guard FileManager.default.fileExists(atPath: path) else { return Config() }
    guard let data = FileManager.default.contents(atPath: path) else { fail("cannot read \(path)") }
    do { return try JSONDecoder().decode(Config.self, from: data) } catch { fail("bad config \(path): \(error)") }
}

func keys(_ c: EKCalendar) -> [String] {
    [c.calendarIdentifier, c.title, "\(c.source?.title ?? "")/\(c.title)"]
}

func matches(_ c: EKCalendar, _ list: [String]?) -> Bool {
    guard let list else { return false }
    return keys(c).contains { list.contains($0) }
}

// MARK: - Output model

struct CalendarOut: Encodable {
    let id: String
    let name: String
    let account: String
    let color: String
}

struct EventOut: Encodable {
    let uid: String
    let title: String
    let location: String?
    let url: String?
    let allDay: Bool
    let start: Int64
    let end: Int64
    let date: String?
    let endDate: String?
    let busy: Bool
    let calendar: String
    let color: String
}

struct ExportOut: Encodable {
    let generatedAt: Int64
    let timezone: String
    let windowStart: Int64
    let windowEnd: Int64
    let calendars: [CalendarOut]
    let events: [EventOut]
}

func ms(_ d: Date) -> Int64 { Int64((d.timeIntervalSince1970 * 1000).rounded()) }

func hex(_ color: NSColor?) -> String {
    guard let c = color?.usingColorSpace(.sRGB) else { return "#8be9fd" }
    func byte(_ v: CGFloat) -> Int { max(0, min(255, Int((v * 255).rounded()))) }
    return String(format: "#%02x%02x%02x", byte(c.redComponent), byte(c.greenComponent), byte(c.blueComponent))
}

// MARK: - Main

disclaimResponsibility()
let opts = parseArgs()
let cfg = loadConfig(opts.config)

func authorize() async -> EKEventStore {
    let status = EKEventStore.authorizationStatus(for: .event)
    if status == .fullAccess { return EKEventStore() }
    if status == .denied || status == .restricted || status == .writeOnly {
        fail("no full Calendars access (\(status.rawValue)); grant it in System Settings → Privacy & Security → Calendars", 3)
    }
    let granted: Bool
    do { granted = try await EKEventStore().requestFullAccessToEvents() } catch { fail("access request failed: \(error.localizedDescription)", 3) }
    guard granted else { fail("Calendars access was not granted", 3) }
    return EKEventStore() // a fresh store sees the calendars the grant unlocked
}

let store = await authorize()
store.refreshSourcesIfNecessary()

let all = store.calendars(for: .event).sorted {
    (($0.source?.title ?? ""), $0.title) < (($1.source?.title ?? ""), $1.title)
}

// Selection and display names; repeated names get " (account)" so the page can tell them apart.
var selected: [EKCalendar] = all.filter { c in
    (cfg.include?.isEmpty ?? true || matches(c, cfg.include)) && !matches(c, cfg.exclude)
}
func baseName(_ c: EKCalendar) -> String {
    for k in keys(c) { if let n = cfg.rename?[k] { return n } }
    return c.title
}
var names: [String: String] = [:]
let counts = Dictionary(grouping: selected, by: baseName).mapValues(\.count)
var used = Set<String>()
for c in selected {
    var n = baseName(c)
    if counts[n, default: 0] > 1 { n = "\(n) (\(c.source?.title ?? "?"))" }
    var unique = n
    var i = 2
    while used.contains(unique) { unique = "\(n) \(i)"; i += 1 }
    used.insert(unique)
    names[c.calendarIdentifier] = unique
}

if opts.listCalendars {
    let rows = all.map { c -> [String] in
        let on = names[c.calendarIdentifier]
        return [on != nil ? "yes" : "no", c.source?.title ?? "", c.title, on ?? "", hex(c.color), c.calendarIdentifier]
    }
    let header = ["export", "account", "title", "shown as", "color", "id"]
    let widths = (0..<header.count).map { i in ([header] + rows).map { $0[i].count }.max() ?? 0 }
    for r in [header] + rows {
        print(r.enumerated().map { i, v in i == r.count - 1 ? v : v.padding(toLength: widths[i], withPad: " ", startingAt: 0) }.joined(separator: "  "))
    }
    exit(0)
}

var tz = TimeZone.current
var greg = Calendar(identifier: .gregorian)
greg.timeZone = tz
let now = Date()
let today = greg.startOfDay(for: now)
let windowStart = greg.date(byAdding: .day, value: -opts.daysBack, to: today)!
let windowEnd = greg.date(byAdding: .day, value: opts.daysAhead, to: today)!

let dayFmt = DateFormatter()
dayFmt.locale = Locale(identifier: "en_US_POSIX")
dayFmt.calendar = greg
dayFmt.timeZone = tz
dayFmt.dateFormat = "yyyy-MM-dd"

let colors = Dictionary(uniqueKeysWithValues: selected.map { ($0.calendarIdentifier, hex($0.color)) })
var events: [EventOut] = []
if !selected.isEmpty {
    // predicateForEvents expands recurrences itself; it caps a span at four years.
    let pred = store.predicateForEvents(withStart: windowStart, end: windowEnd, calendars: selected)
    for ev in store.events(matching: pred) {
        guard ev.status != .canceled, let c = ev.calendar, let name = names[c.calendarIdentifier],
              let s = ev.startDate, var e = ev.endDate else { continue }
        if e < s { e = s }
        let uid = ev.calendarItemExternalIdentifier ?? ev.calendarItemIdentifier
        let busy: Bool
        switch ev.availability {
        case .free: busy = false
        default: busy = true // busy, tentative, unavailable, not supported
        }
        let location = ev.location?.trimmingCharacters(in: .whitespacesAndNewlines)
        let common = (uid: uid, title: ev.title ?? "", location: (location?.isEmpty ?? true) ? nil : location,
                      url: ev.url?.absoluteString, color: colors[c.calendarIdentifier] ?? "#8be9fd")
        if ev.isAllDay {
            // Dates in this Mac's zone; endDate exclusive. EventKit's all-day end is either the
            // last day's 23:59:59 or the next midnight: step back a second, then forward a day.
            let sd = greg.startOfDay(for: s)
            var ed = greg.date(byAdding: .day, value: 1, to: greg.startOfDay(for: e.addingTimeInterval(-1)))!
            if ed <= sd { ed = greg.date(byAdding: .day, value: 1, to: sd)! }
            events.append(EventOut(uid: common.uid, title: common.title, location: common.location, url: common.url,
                                   allDay: true, start: ms(sd), end: ms(ed), date: dayFmt.string(from: sd),
                                   endDate: dayFmt.string(from: ed), busy: busy, calendar: name, color: common.color))
        } else {
            events.append(EventOut(uid: common.uid, title: common.title, location: common.location, url: common.url,
                                   allDay: false, start: ms(s), end: ms(e), date: nil, endDate: nil,
                                   busy: busy, calendar: name, color: common.color))
        }
    }
}
events.sort { ($0.start, $1.allDay ? 1 : 0, $0.title) < ($1.start, $0.allDay ? 1 : 0, $1.title) }

let out = ExportOut(
    generatedAt: ms(now), timezone: tz.identifier, windowStart: ms(windowStart), windowEnd: ms(windowEnd),
    calendars: selected.map { CalendarOut(id: $0.calendarIdentifier, name: names[$0.calendarIdentifier]!,
                                          account: $0.source?.title ?? "", color: colors[$0.calendarIdentifier]!) },
    events: events
)
let enc = JSONEncoder()
enc.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
let data: Data
do { data = try enc.encode(out) } catch { fail("encoding failed: \(error)") }

if opts.stdout {
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data("\n".utf8))
    note("\(events.count) events from \(selected.count) of \(all.count) calendars")
    exit(0)
}

// Atomic write: temp file in the same directory, then rename over the old export.
let outURL = URL(fileURLWithPath: opts.out)
let dir = outURL.deletingLastPathComponent().path
do {
    try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
} catch { fail("cannot create \(dir): \(error.localizedDescription)") }
let tmp = "\(opts.out).tmp-\(getpid())"
guard FileManager.default.createFile(atPath: tmp, contents: data, attributes: [.posixPermissions: 0o600]) else {
    fail("cannot write \(tmp)")
}
guard rename(tmp, opts.out) == 0 else {
    let err = String(cString: strerror(errno))
    unlink(tmp)
    fail("cannot rename into \(opts.out): \(err)")
}
let stamp = ISO8601DateFormatter.string(from: now, timeZone: tz, formatOptions: [.withFullDate, .withFullTime, .withSpaceBetweenDateAndTime])
note("\(stamp) exported \(events.count) events from \(selected.count) of \(all.count) calendars")

if !opts.then.isEmpty {
    setenv("CALENDAR_EXPORT_FILE", opts.out, 1)
    var argv: [UnsafeMutablePointer<CChar>?] = opts.then.map { strdup($0) } + [nil]
    execvp(opts.then[0], &argv)
    fail("cannot exec \(opts.then[0]): \(String(cString: strerror(errno)))")
}
