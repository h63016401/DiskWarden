//! Pure review decisions. Only digests and eligibility facts enter this
//! module. No paths, deletion functions, registry access or process control.
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashSet;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Plan {
    when: u64,
    now: u64,
    proof_time: u64,
    revision: u64,
    proof_revision: u64,
    summary_only: bool,
    compact: bool,
    policy_matches: bool,
    rows: Vec<Row>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Row {
    index: usize,
    allowed: bool,
    partial: bool,
    disk: bool,
    expected: String,
    actual: Option<String>,
}
pub fn check(request: &Value) -> Option<Value> {
    let plan: Plan = serde_json::from_value(request["plan"].clone()).ok()?;
    if plan.summary_only || plan.proof_time != plan.when || plan.proof_revision != plan.revision {
        return Some(json!({"reason":"replaced"}));
    }
    if plan.now < plan.when || plan.now - plan.when > 1_800_000 {
        return Some(json!({"reason":"expired"}));
    }
    if !plan.policy_matches {
        return Some(json!({"reason":"policy"}));
    }
    if plan.rows.is_empty() {
        return Some(json!({"reason":"scope"}));
    }
    let mut seen = HashSet::new();
    let mut rows = vec![];
    for row in plan.rows {
        if !seen.insert(row.index) || row.disk != plan.compact {
            return Some(json!({"reason":"scope"}));
        }
        let status = if row.partial {
            "partial"
        } else if !row.allowed {
            "protected"
        } else if row.actual.is_none() {
            "unavailable"
        } else if row.actual.as_ref() != Some(&row.expected) || row.expected.len() != 64 {
            "changed"
        } else {
            "allow"
        };
        rows.push(status);
    }
    Some(json!({"rows":rows}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn strict_review() {
        let a = "a".repeat(64);
        let mut req = json!({"plan":{"when":1,"now":2,"proofTime":1,"revision":0,"proofRevision":0,"summaryOnly":false,"compact":false,"policyMatches":true,
      "rows":[{"index":1,"allowed":true,"partial":false,"disk":false,"expected":a,"actual":a}]}});
        assert_eq!(check(&req).unwrap()["rows"][0], "allow");
        req["plan"]["rows"][0]["actual"] = json!("b".repeat(64));
        assert_eq!(check(&req).unwrap()["rows"][0], "changed");
        req["plan"]["summaryOnly"] = json!(true);
        assert_eq!(check(&req).unwrap()["reason"], "replaced");
        req["plan"]["summaryOnly"] = json!(false);
        req["plan"]["now"] = json!(1800002);
        assert_eq!(check(&req).unwrap()["reason"], "expired");
    }
}
