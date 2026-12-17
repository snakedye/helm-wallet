//! Differential fixture helper linked to the pinned `helm-core` commit.
//!
//! Reads explicit outpoints, outputs, secrets, and optional V1 address
//! derivations as JSON from stdin and emits the core-derived sighash, signed
//! transaction JSON, signatures, public keys, and transaction hash. It is
//! intentionally policy-free so tests can compare arbitrary plans that the
//! wallet and CLI would otherwise select differently.

use std::error::Error;
use std::io::Read;

use helm_core::{Input, Output, OutputId, Transaction, Version, keypair, sighash};
use serde::{Deserialize, Serialize};

/// `Transaction::hash` encodes input and output counts as fixed-width
/// big-endian u64 values on every host, never the pointer width.
const HASH_COUNT_WIDTH_BYTES: u8 = 8;

#[derive(Deserialize)]
struct FixtureRequest {
    outpoints: Vec<OutpointSpec>,
    outputs: Vec<OutputSpec>,
    secrets: Vec<String>,
    #[serde(default)]
    v1_outputs: Vec<V1OutputSpec>,
}

#[derive(Deserialize)]
struct OutpointSpec {
    tx_hash: String,
    index: u8,
}

#[derive(Deserialize)]
struct OutputSpec {
    version: u8,
    amount: u64,
    data: String,
    commitment: String,
}

#[derive(Deserialize)]
struct V1OutputSpec {
    public_key: String,
    amount: u64,
    data: String,
}

#[derive(Serialize)]
struct FixtureResponse {
    sighash: String,
    hash: String,
    signatures: Vec<String>,
    public_keys: Vec<String>,
    transaction: Transaction,
    v1_outputs: Vec<Output>,
    hash_count_width_bytes: u8,
}

fn decode_hash(value: &str, label: &str) -> Result<[u8; 32], Box<dyn Error>> {
    const_hex::decode_to_array(value)
        .map_err(|error| format!("{label} must be 32 bytes of hexadecimal: {error}").into())
}

fn decode_secret(value: &str) -> Result<[u8; 32], Box<dyn Error>> {
    const_hex::decode_to_array(value)
        .map_err(|error| format!("secret key must be 32 bytes of hexadecimal: {error}").into())
}

fn decode_version(value: u8) -> Result<Version, Box<dyn Error>> {
    if value == 0 {
        return Err("ordinary output version 0 is reserved".into());
    }
    serde_json::from_value(serde_json::Value::from(value))
        .map_err(|error| format!("invalid output version {value}: {error}").into())
}

fn execute(request: FixtureRequest) -> Result<FixtureResponse, Box<dyn Error>> {
    if request.secrets.is_empty() {
        return Err("at least one secret key is required".into());
    }

    let secrets = request
        .secrets
        .iter()
        .map(|secret| decode_secret(secret))
        .collect::<Result<Vec<_>, _>>()?;

    let outpoints = request
        .outpoints
        .iter()
        .map(|outpoint| {
            Ok(OutputId::new(
                decode_hash(&outpoint.tx_hash, "outpoint tx hash")?,
                outpoint.index,
            ))
        })
        .collect::<Result<Vec<_>, Box<dyn Error>>>()?;

    let mut outputs = Vec::with_capacity(request.outputs.len());
    for output in &request.outputs {
        let version = decode_version(output.version)?;
        let data = decode_hash(&output.data, "output data")?;
        let commitment = decode_hash(&output.commitment, "output commitment")?;
        outputs.push(Output::to_address(
            version,
            output.amount,
            &commitment,
            &data,
        ));
    }

    let mut v1_outputs = Vec::with_capacity(request.v1_outputs.len());
    for output in &request.v1_outputs {
        let public_key = decode_hash(&output.public_key, "v1 output public key")?;
        let data = decode_hash(&output.data, "v1 output data")?;
        v1_outputs.push(Output::new_v1(output.amount, &public_key, &data));
    }

    let digest = sighash(outpoints.iter(), outputs.iter());
    let mut inputs = Vec::with_capacity(outpoints.len());
    for (index, outpoint) in outpoints.iter().enumerate() {
        let secret = if secrets.len() == 1 {
            &secrets[0]
        } else {
            secrets
                .get(index)
                .ok_or_else(|| format!("missing secret for input {index}"))?
        };
        let signing_key = keypair(secret);
        let input = Input::builder()
            .with_output_id(*outpoint)
            .sign(signing_key.as_bytes(), digest)
            .build()
            .ok_or("failed to build signed input")?;
        inputs.push(input);
    }

    let transaction = Transaction::new(inputs, outputs);
    let hash = transaction.hash();
    let transaction_json = serde_json::to_value(&transaction)?;
    let signed_inputs = transaction_json
        .get("inputs")
        .and_then(|value| value.as_array())
        .ok_or("transaction inputs were not serialized as an array")?;

    let mut signatures = Vec::with_capacity(signed_inputs.len());
    let mut public_keys = Vec::with_capacity(signed_inputs.len());
    for input in signed_inputs {
        signatures.push(
            input
                .get("signature")
                .and_then(|value| value.as_str())
                .ok_or("input signature was not serialized as hexadecimal")?
                .to_string(),
        );
        public_keys.push(
            input
                .get("public_key")
                .and_then(|value| value.as_str())
                .ok_or("input public key was not serialized as hexadecimal")?
                .to_string(),
        );
    }

    Ok(FixtureResponse {
        sighash: const_hex::encode(digest),
        hash: const_hex::encode(hash),
        signatures,
        public_keys,
        transaction,
        v1_outputs,
        hash_count_width_bytes: HASH_COUNT_WIDTH_BYTES,
    })
}

fn main() {
    if let Err(error) = run() {
        eprintln!("helm fixture: {error}");
        std::process::exit(1);
    }
}

fn run() -> Result<(), Box<dyn Error>> {
    let mut input = String::new();
    std::io::stdin().read_to_string(&mut input)?;
    let request: FixtureRequest = serde_json::from_str(&input)?;
    let response = execute(request)?;
    println!("{}", serde_json::to_string(&response)?);
    Ok(())
}
