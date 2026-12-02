use anchor_lang::prelude::Pubkey;
use solana_sha256_hasher::hashv;

/// Domain separation prefixes prevent second-preimage attacks between leaves and internal nodes.
pub const LEAF_PREFIX: u8 = 0x00;
pub const NODE_PREFIX: u8 = 0x01;
pub const MAX_PROOF_DEPTH: usize = 32;

/// Leaf hash: sha256(0x00 || user_pubkey_32 || entitlement_u64_le_8).
pub fn hash_leaf(user: &Pubkey, entitlement: u64) -> [u8; 32] {
    let ent_bytes = entitlement.to_le_bytes();
    hashv(&[&[LEAF_PREFIX], user.as_ref(), &ent_bytes]).to_bytes()
}

/// Internal node hash: sha256(0x01 || min(a, b) || max(a, b)).
pub fn hash_pair(a: &[u8; 32], b: &[u8; 32]) -> [u8; 32] {
    if a <= b {
        hashv(&[&[NODE_PREFIX], a.as_ref(), b.as_ref()]).to_bytes()
    } else {
        hashv(&[&[NODE_PREFIX], b.as_ref(), a.as_ref()]).to_bytes()
    }
}

/// Verifies a sorted-pair, domain-separated SHA-256 Merkle proof.
pub fn verify_proof(proof: &[[u8; 32]], root: [u8; 32], user: &Pubkey, entitlement: u64) -> bool {
    if proof.len() > MAX_PROOF_DEPTH || *user == Pubkey::default() {
        return false;
    }
    let mut computed = hash_leaf(user, entitlement);
    for sibling in proof {
        computed = hash_pair(&computed, sibling);
    }
    computed == root
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::str::FromStr;

    #[test]
    fn leaf_and_node_prefixes_are_domain_separated() {
        let user = Pubkey::new_from_array([7u8; 32]);
        let leaf = hash_leaf(&user, 1_000_000_000);
        let node = hash_pair(&leaf, &leaf);
        assert_ne!(leaf, node);
        assert_eq!(hash_pair(&leaf, &node), hash_pair(&node, &leaf));
    }

    #[test]
    fn sentinel_pubkey_is_rejected() {
        let sentinel = Pubkey::default();
        let root = hash_leaf(&sentinel, 0);
        assert!(!verify_proof(&[], root, &sentinel, 0));
    }

    #[test]
    fn matches_shared_ts_merkle_vector_if_present() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/merkle-vector.json"
        );
        if !std::path::Path::new(path).exists() {
            return;
        }
        #[derive(serde::Deserialize)]
        struct LeafVec {
            user: String,
            entitlement: String,
            proof: Vec<String>,
        }
        #[derive(serde::Deserialize)]
        struct Vector {
            root: String,
            leaves: Vec<LeafVec>,
        }
        fn decode_hex32(s: &str) -> [u8; 32] {
            let clean = s.strip_prefix("0x").unwrap_or(s);
            assert_eq!(clean.len(), 64);
            let mut out = [0u8; 32];
            for i in 0..32 {
                out[i] = u8::from_str_radix(&clean[i * 2..i * 2 + 2], 16).unwrap();
            }
            out
        }

        let raw = std::fs::read_to_string(path).unwrap();
        let v: Vector = serde_json::from_str(&raw).unwrap();
        let root = decode_hex32(&v.root);
        let mut verified_non_sentinel = 0usize;
        for l in &v.leaves {
            let pk = Pubkey::from_str(&l.user).unwrap();
            let ent: u64 = l.entitlement.parse().unwrap();
            let proof: Vec<[u8; 32]> = l.proof.iter().map(|p| decode_hex32(p)).collect();
            if pk == Pubkey::default() {
                assert!(!verify_proof(&proof, root, &pk, ent));
                // Still confirm raw root recomputation matches for the sentinel leaf.
                let mut h = hash_leaf(&pk, ent);
                for sib in &proof {
                    h = hash_pair(&h, sib);
                }
                assert_eq!(h, root);
            } else {
                assert!(verify_proof(&proof, root, &pk, ent), "failed for {}", l.user);
                assert!(!verify_proof(&proof, root, &pk, ent + 1));
                verified_non_sentinel += 1;
            }
        }
        assert!(verified_non_sentinel >= 5);
    }
}
