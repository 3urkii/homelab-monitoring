//! oura-stager: stage every ring bedtime in an open_oura DB with open_oura's bundled
//! sleep stager (Rust port of Oura's NSSA pipeline + GBT classifier), print JSON.
//!
//! Usage: oura-stager <oura.db> [profile.json]
//! Opens the DB read-only. Run it on a `.backup` snapshot, never the live sync DB.

use std::collections::BTreeMap;
use std::time::{SystemTime, UNIX_EPOCH};

use oura_analysis::ported::sleepstaging::{
    events::{collect, profile_scalars},
    feature_columns::SUMMARY_LABELS,
    pipeline::{stage_night_default, Inputs},
    postprocess::aggregate_30sec_to_5min,
};
use rusqlite::{Connection, OpenFlags};
use serde_json::{json, Value};

const TAG_TIME_SYNC: u8 = 0x42;
const TAG_BEDTIME: u8 = 0x76;

type Event = (i64, u8, String, i64); // (ring ds, tag, decoded json, captured_unix)

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 2 {
        eprintln!("usage: oura-stager <oura.db> [profile.json]");
        std::process::exit(2);
    }
    match run(&args[1], args.get(2).map(String::as_str)) {
        Ok(v) => println!("{}", serde_json::to_string(&v).unwrap()),
        Err(e) => {
            eprintln!("oura-stager: {e}");
            std::process::exit(1);
        }
    }
}

fn run(db: &str, profile: Option<&str>) -> Result<Value, String> {
    let con = Connection::open_with_flags(db, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| format!("open {db}: {e}"))?;
    // events_with_anchors adds phone time anchors as tag 0x42 rows, as open_health reads them.
    let mut st = con
        .prepare(
            "SELECT ring_timestamp, tag, decoded_json, captured_unix FROM events_with_anchors \
             WHERE decoded_json IS NOT NULL ORDER BY captured_unix, id",
        )
        .map_err(|e| e.to_string())?;
    let events: Vec<Event> = st
        .query_map([], |r| Ok((r.get(0)?, r.get::<_, i64>(1)? as u8, r.get(2)?, r.get(3)?)))
        .map_err(|e| e.to_string())?
        .filter_map(Result::ok)
        .collect();
    if events.is_empty() {
        return Err("no decoded events".into());
    }

    let scalars = read_scalars(profile);

    // Fallback clock for events captured before any ring time_sync: nearest sync by ring time.
    let mut syncs: Vec<(i64, i64)> = events
        .iter()
        .filter(|e| e.1 == TAG_TIME_SYNC)
        .filter_map(|e| {
            let v: Value = serde_json::from_str(&e.2).ok()?;
            Some((e.0, v["unix_time"].as_i64()?))
        })
        .collect();
    syncs.sort();
    if syncs.is_empty() {
        return Err("no time_sync events; cannot date nights".into());
    }
    let fallback = move |ds: i64, _cu: i64| -> f64 {
        let (d, u) = *syncs.iter().min_by_key(|s| (s.0 - ds).abs()).unwrap();
        u as f64 + (ds - d) as f64 / 10.0
    };

    // Bedtimes: a later bedtime_period with the same start replaces the earlier one (Android
    // NssaManager behaviour). Keep the last by ring time per start.
    let mut beds: BTreeMap<i64, (i64, i64, i64)> = BTreeMap::new(); // start -> (end, emit ds, captured)
    for (ds, tag, js, cu) in &events {
        if *tag != TAG_BEDTIME {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(js) else { continue };
        let (Some(s), Some(e)) = (v["bedtime_start_ds"].as_i64(), v["bedtime_end_ds"].as_i64()) else {
            continue;
        };
        if e <= s {
            continue;
        }
        match beds.get(&s) {
            Some(&(_, prev_ds, _)) if prev_ds >= *ds => {}
            _ => {
                beds.insert(s, (e, *ds, *cu));
            }
        }
    }

    let mut nights = Vec::new();
    let mut errors = Vec::new();
    for (start_ds, (end_ds, _, captured)) in beds {
        match stage_one(&events, &fallback, start_ds, end_ds, captured, scalars) {
            Ok(n) => nights.push(n),
            Err(e) => errors.push(json!({ "start_ds": start_ds, "end_ds": end_ds, "error": e })),
        }
    }

    let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    Ok(json!({
        "generated_at": now,
        "classifier": "open_oura bundled GBT (oura-analysis ef5d6c3)",
        "stage_codes": { "0": "unknown", "1": "deep", "2": "light", "3": "rem", "4": "wake" },
        "nights": nights,
        "errors": errors,
    }))
}

fn read_scalars(profile: Option<&str>) -> [f32; 3] {
    let v: Value = profile
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or(Value::Null);
    profile_scalars(
        v["age"].as_f64().unwrap_or(30.0),
        v["height_m"].as_f64().unwrap_or(0.0),
        v["weight_kg"].as_f64().unwrap_or(0.0),
        v["sex"].as_str().and_then(|s| s.chars().next()).unwrap_or('O'),
    )
}

fn stage_one(
    events: &[Event],
    fallback: &dyn Fn(i64, i64) -> f64,
    start_ds: i64,
    end_ds: i64,
    captured: i64,
    scalars: [f32; 3],
) -> Result<Value, String> {
    let w = collect(events, fallback, start_ds, end_ds, captured, scalars)?;
    let acm_values: Vec<[f32; 6]> = w.acm.iter().map(|a| a.1).collect();
    let acm_ts: Vec<i64> = w.acm.iter().map(|a| a.0).collect();
    let ibi_values: Vec<[f32; 3]> = w.beats.iter().map(|b| [b.1, b.2, b.3]).collect();
    let ibi_ts: Vec<i64> = w.beats.iter().map(|b| b.0).collect();
    let temp_values: Vec<f32> = w.temp.iter().map(|t| t.1).collect();
    let temp_ts: Vec<i64> = w.temp.iter().map(|t| t.0).collect();
    let inp = Inputs {
        acm_values: &acm_values,
        acm_timestamps: &acm_ts,
        ibi_values: &ibi_values,
        ibi_timestamps: &ibi_ts,
        temp_values: &temp_values,
        temp_timestamps: &temp_ts,
        scalars,
        bedtime: [w.start_ms, w.end_ms],
    };
    let out = stage_night_default(&inp, true, true).map_err(|e| format!("{e:?}"))?;

    let labels: Vec<f32> = (0..out.stages.rows).map(|i| out.stages.at(i, 0)).collect();
    let codes: Vec<i64> = labels.iter().map(|&l| l as i64).collect();
    let n = codes.len().max(1) as f64;
    let count = |c: i64| codes.iter().filter(|&&x| x == c).count();
    let pct = |c: i64| (count(c) as f64 / n * 1000.0).round() / 10.0;
    let asleep = count(1) + count(2) + count(3);
    let latency_epochs = codes.iter().position(|&c| (1..=3).contains(&c));
    let debug: serde_json::Map<String, Value> = SUMMARY_LABELS
        .iter()
        .zip(out.debug.iter())
        .map(|(k, v)| (k.to_string(), json!(if v.is_finite() { Some(*v) } else { None })))
        .collect();

    Ok(json!({
        "start_ds": start_ds,
        "end_ds": end_ds,
        "bedtime_start_unix": w.start_ms / 1000,
        "bedtime_end_unix": w.end_ms / 1000,
        "t0_unix": out.timestamps_ms.first().map(|t| t / 1000),
        "epoch_s": 30,
        "stages": codes,
        "stages_5min": aggregate_30sec_to_5min(&labels).iter().map(|&l| l as i64).collect::<Vec<_>>(),
        "deep_pct": pct(1),
        "light_pct": pct(2),
        "rem_pct": pct(3),
        "wake_pct": pct(4),
        "asleep_min": asleep as f64 * 0.5,
        "in_bed_min": codes.len() as f64 * 0.5,
        "efficiency_pct": (asleep as f64 / n * 1000.0).round() / 10.0,
        "latency_min": latency_epochs.map(|e| e as f64 * 0.5),
        "inputs": { "beats_raw": w.raw_beats, "beats_valid": w.beats.iter().filter(|b| b.3 == 1.0).count(),
                    "acm_epochs": w.acm.len(), "temp_samples": w.temp.len() },
        "debug": debug,
    }))
}
