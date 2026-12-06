//! herdr-orchestrator-core: motor determinista compartido por el plugin `agent-control-center`
//! y la skill `herdr-orchestrator`. No contiene UI ni invoca modelos de IA.

pub mod activity;
pub mod adapters;
pub mod comms;
pub mod contract;
pub mod discovery;
pub mod error;
pub mod git;
pub mod herdr;
pub mod inbox;
pub mod json;
pub mod plan;
pub mod plans;
pub mod proc;
pub mod registry;
pub mod runtime;
pub mod spec;
pub mod state;
pub mod transcript;

pub use error::{Error, Result};
