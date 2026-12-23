#![no_std]
use soroban_sdk::xdr::ToXdr;
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, panic_with_error, Address, BytesN, Env,
    String, Vec,
};

mod groth16;
// ShieldedPool spike (#62) — gated behind the `pool` feature so the production
// Groth16Verifier wasm is unchanged. See Cargo.toml. On-chain MiMC was measured
// to exceed Soroban's tx budget; this is a tested reference, not the shipping
// pool (which should use Approach C — off-chain tree — or fewer MiMC rounds).
#[cfg(feature = "pool")]
mod mimc;
#[cfg(feature = "pool")]
mod mimc_constants;
#[cfg(feature = "pool")]
mod pool;
#[cfg(all(test, feature = "pool"))]
mod withdraw_fixture;

/// Typed errors of the commitment recorder. Codes are part of the contract's
/// public interface: the app maps `Error(Contract, #1)` to a non-retrying
/// "already recorded" refusal (#287). Never renumber.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum VerifierError {
    /// `shielded_transfer` was called again with an `intent_id` that is already recorded.
    AlreadyRecorded = 1,
}

/// Persistent storage keys of the commitment recorder.
#[contracttype]
#[derive(Clone)]
pub enum VerifierKey {
    /// Set once an intent is recorded, by any sender. The key is the SHA-256 of
    /// the XDR encoding of `intent_id`: fixed size, whatever the id's length.
    Recorded(BytesN<32>),
}

fn recorded_key(env: &Env, intent_id: &String) -> VerifierKey {
    let digest = env.crypto().sha256(&intent_id.clone().to_xdr(env));
    VerifierKey::Recorded(digest.to_bytes())
}

#[contract]
pub struct Groth16Verifier;

#[contractimpl]
impl Groth16Verifier {
    /// Record a shielded-transfer intent as a contract event.
    ///
    /// This is a COMMITMENT RECORDER, not a privacy pool: no tokens move and
    /// no note/nullifier state is kept (that remains future work). It anchors
    /// the payment's commitment on-chain so the off-chain watcher can confirm
    /// the intent by contract event.
    ///
    /// `sender` must authorize the call (`require_auth`), so only the account
    /// that records the intent can record it (#285). The contract accepts any
    /// sender address; which account the app uses is an app-side choice.
    ///
    /// Each `intent_id` can be recorded once, whoever the sender is (#287): a
    /// second call with the same id fails with `VerifierError::AlreadyRecorded`
    /// and publishes nothing. `is_recorded` reads it. Accepted trade-off: an
    /// account that learns an id before it is recorded can use it up. Ids are
    /// random 128-bit values, and the payment can be made again with a new one.
    ///
    /// Event shape (what `watch-onchain` filters on):
    ///   topics = (intent_id,)            — the reconciliation join key (unchanged)
    ///   data   = (sender, commitment)    — who recorded it + the payment's proofHash
    /// Contracts deployed before #285 published `data = commitment` alone; the
    /// app's event decoder accepts both shapes.
    pub fn shielded_transfer(
        env: Env,
        sender: Address,
        intent_id: String,
        amount: String,
        source_asset: String,
        commitment: String,
    ) {
        sender.require_auth();

        let key = recorded_key(&env, &intent_id);
        let storage = env.storage().persistent();
        if storage.has(&key) {
            panic_with_error!(&env, VerifierError::AlreadyRecorded);
        }
        storage.set(&key, &true);
        // Extended once, here, to the network's maximum TTL. Using the maximum as
        // the threshold too makes this independent of the network's minimum TTL.
        let max_ttl = env.storage().max_ttl();
        storage.extend_ttl(&key, max_ttl, max_ttl);

        // amount/source_asset stay out of the event payload; they are already
        // visible as call arguments in the tx envelope and add nothing to the
        // join. The event carries only join key, sender and commitment.
        let _ = (&amount, &source_asset);
        env.events().publish((intent_id,), (sender, commitment));
    }

    /// Whether `intent_id` has already been recorded by `shielded_transfer`.
    /// Read-only; anyone can call it.
    pub fn is_recorded(env: Env, intent_id: String) -> bool {
        env.storage()
            .persistent()
            .has(&recorded_key(&env, &intent_id))
    }

    /// Generic Groth16 verification over BLS12-381 using Soroban host pairings.
    ///
    /// `neg_a` is the NEGATION of proof.A (the caller pre-negates so the contract
    /// performs a single multi-pairing check). Public-input scalars are 32-byte
    /// big-endian, each < r. Returns true iff the proof verifies.
    ///
    /// Check: e(-A, B) * e(alpha, beta) * e(vk_x, gamma) * e(C, delta) == 1,
    /// where vk_x = IC[0] + sum_i pub_i * IC[i+1].
    #[allow(clippy::too_many_arguments)]
    pub fn verify(
        env: Env,
        vk_alpha: BytesN<96>,
        vk_beta: BytesN<192>,
        vk_gamma: BytesN<192>,
        vk_delta: BytesN<192>,
        vk_ic: Vec<BytesN<96>>,
        neg_a: BytesN<96>,
        b: BytesN<192>,
        c: BytesN<96>,
        pub_signals: Vec<BytesN<32>>,
    ) -> bool {
        // Delegates to the shared verifier (crate::groth16), reused by ShieldedPool.
        crate::groth16::verify(
            &env, &vk_alpha, &vk_beta, &vk_gamma, &vk_delta, &vk_ic, &neg_a, &b, &c, &pub_signals,
        )
    }
}

#[cfg(test)]
mod test {
    extern crate std;
    use super::*;
    use soroban_sdk::testutils::{Address as _, AuthorizedFunction, AuthorizedInvocation, Events, MockAuth, MockAuthInvoke};
    use soroban_sdk::{vec, Env, IntoVal, String};

    struct Args {
        intent: String,
        amount: String,
        asset: String,
        commitment: String,
    }

    fn setup() -> (Env, Address, Args) {
        let env = Env::default();
        let contract_id = env.register(Groth16Verifier, ());
        let args = Args {
            intent: String::from_str(&env, "intent_abc123"),
            amount: String::from_str(&env, "1200.00"),
            asset: String::from_str(&env, "USDC"),
            commitment: String::from_str(&env, "0xdeadbeef"),
        };
        (env, contract_id, args)
    }

    #[test]
    fn authorized_sender_records_intent_with_sender_and_commitment() {
        let (env, contract_id, a) = setup();
        let client = Groth16VerifierClient::new(&env, &contract_id);
        let sender = Address::generate(&env);
        env.mock_all_auths();

        client.shielded_transfer(&sender, &a.intent, &a.amount, &a.asset, &a.commitment);

        // The sender's authorization was required for exactly this call.
        assert_eq!(
            env.auths(),
            std::vec![(
                sender.clone(),
                AuthorizedInvocation {
                    function: AuthorizedFunction::Contract((
                        contract_id.clone(),
                        soroban_sdk::Symbol::new(&env, "shielded_transfer"),
                        (sender.clone(), a.intent.clone(), a.amount.clone(), a.asset.clone(), a.commitment.clone())
                            .into_val(&env),
                    )),
                    sub_invocations: std::vec![],
                }
            )]
        );
        // Topic stays (intent_id,) so the watcher's filter is unchanged.
        assert_eq!(
            env.events().all(),
            vec![
                &env,
                (
                    contract_id,
                    (a.intent,).into_val(&env),
                    (sender, a.commitment).into_val(&env)
                ),
            ]
        );
    }

    #[test]
    fn call_without_sender_authorization_is_refused() {
        let (env, contract_id, a) = setup();
        let client = Groth16VerifierClient::new(&env, &contract_id);
        let sender = Address::generate(&env);

        // No auth mocked: require_auth must fail and nothing is recorded.
        let res = client.try_shielded_transfer(&sender, &a.intent, &a.amount, &a.asset, &a.commitment);
        assert!(res.is_err());
        assert_eq!(env.events().all().len(), 0);
        assert!(!client.is_recorded(&a.intent));
    }

    #[test]
    fn authorization_for_different_arguments_is_refused() {
        let (env, contract_id, a) = setup();
        let client = Groth16VerifierClient::new(&env, &contract_id);
        let sender = Address::generate(&env);

        // `sender` signed for another commitment, so this call is not covered.
        let signed = String::from_str(&env, "0xfeedface");
        env.mock_auths(&[MockAuth {
            address: &sender,
            invoke: &MockAuthInvoke {
                contract: &contract_id,
                fn_name: "shielded_transfer",
                args: (sender.clone(), a.intent.clone(), a.amount.clone(), a.asset.clone(), signed)
                    .into_val(&env),
                sub_invokes: &[],
            },
        }]);
        let res = client.try_shielded_transfer(&sender, &a.intent, &a.amount, &a.asset, &a.commitment);
        assert!(res.is_err());
        assert_eq!(env.events().all().len(), 0);
        assert!(!client.is_recorded(&a.intent));
    }

    #[test]
    fn a_refused_unauthorized_call_does_not_use_up_the_intent() {
        let (env, contract_id, a) = setup();
        let client = Groth16VerifierClient::new(&env, &contract_id);
        let sender = Address::generate(&env);

        let res = client.try_shielded_transfer(&sender, &a.intent, &a.amount, &a.asset, &a.commitment);
        assert!(res.is_err());

        // The same intent can still be recorded once the sender authorizes it.
        env.mock_all_auths();
        client.shielded_transfer(&sender, &a.intent, &a.amount, &a.asset, &a.commitment);
        assert_eq!(env.events().all().len(), 1);
        assert!(client.is_recorded(&a.intent));
    }

    #[test]
    fn authorization_from_a_different_account_is_refused() {
        let (env, contract_id, a) = setup();
        let client = Groth16VerifierClient::new(&env, &contract_id);
        let sender = Address::generate(&env);
        let other = Address::generate(&env);

        // `other` signs for this exact invocation, but the contract asks `sender`.
        env.mock_auths(&[MockAuth {
            address: &other,
            invoke: &MockAuthInvoke {
                contract: &contract_id,
                fn_name: "shielded_transfer",
                args: (sender.clone(), a.intent.clone(), a.amount.clone(), a.asset.clone(), a.commitment.clone())
                    .into_val(&env),
                sub_invokes: &[],
            },
        }]);
        let res = client.try_shielded_transfer(&sender, &a.intent, &a.amount, &a.asset, &a.commitment);
        assert!(res.is_err());
        assert_eq!(env.events().all().len(), 0);
        assert!(!client.is_recorded(&a.intent));
    }

    #[test]
    fn repeated_intent_is_refused_with_already_recorded() {
        let (env, contract_id, a) = setup();
        let client = Groth16VerifierClient::new(&env, &contract_id);
        let sender = Address::generate(&env);
        env.mock_all_auths();

        client.shielded_transfer(&sender, &a.intent, &a.amount, &a.asset, &a.commitment);
        assert_eq!(env.events().all().len(), 1);

        // Same intent_id again (even with a different commitment): typed refusal.
        let res = client.try_shielded_transfer(
            &sender,
            &a.intent,
            &a.amount,
            &a.asset,
            &String::from_str(&env, "0xfeedface"),
        );
        assert_eq!(
            res,
            Err(Ok(soroban_sdk::Error::from_contract_error(
                VerifierError::AlreadyRecorded as u32
            )))
        );
        // A failed invocation publishes no event.
        assert_eq!(env.events().all().len(), 0);
    }

    #[test]
    fn a_different_intent_is_still_recorded() {
        let (env, contract_id, a) = setup();
        let client = Groth16VerifierClient::new(&env, &contract_id);
        let sender = Address::generate(&env);
        env.mock_all_auths();

        client.shielded_transfer(&sender, &a.intent, &a.amount, &a.asset, &a.commitment);
        let other = String::from_str(&env, "intent_def456");
        client.shielded_transfer(&sender, &other, &a.amount, &a.asset, &a.commitment);

        assert!(client.is_recorded(&a.intent));
        assert!(client.is_recorded(&other));
    }

    #[test]
    fn repeated_intent_from_another_sender_is_refused() {
        let (env, contract_id, a) = setup();
        let client = Groth16VerifierClient::new(&env, &contract_id);
        env.mock_all_auths();

        client.shielded_transfer(&Address::generate(&env), &a.intent, &a.amount, &a.asset, &a.commitment);
        let res = client.try_shielded_transfer(
            &Address::generate(&env),
            &a.intent,
            &a.amount,
            &a.asset,
            &a.commitment,
        );
        assert_eq!(
            res,
            Err(Ok(soroban_sdk::Error::from_contract_error(
                VerifierError::AlreadyRecorded as u32
            )))
        );
    }

    #[test]
    fn is_recorded_is_false_before_and_true_after() {
        let (env, contract_id, a) = setup();
        let client = Groth16VerifierClient::new(&env, &contract_id);
        let sender = Address::generate(&env);

        // Read-only: no authorization needed.
        assert!(!client.is_recorded(&a.intent));
        env.mock_all_auths();
        client.shielded_transfer(&sender, &a.intent, &a.amount, &a.asset, &a.commitment);
        assert!(client.is_recorded(&a.intent));
        assert!(!client.is_recorded(&String::from_str(&env, "intent_never_sent")));
    }

    #[test]
    fn recorded_entry_ttl_is_extended_to_the_maximum() {
        use soroban_sdk::testutils::{storage::Persistent as _, Ledger as _};
        let (env, contract_id, a) = setup();
        // A minimum TTL already far above zero must not stop the extension.
        env.ledger().with_mut(|l| {
            l.min_persistent_entry_ttl = 2_073_600;
            l.max_entry_ttl = 3_110_400;
        });
        let client = Groth16VerifierClient::new(&env, &contract_id);
        let sender = Address::generate(&env);
        env.mock_all_auths();

        client.shielded_transfer(&sender, &a.intent, &a.amount, &a.asset, &a.commitment);
        let ttl = env.as_contract(&contract_id, || {
            let key = recorded_key(&env, &a.intent);
            env.storage().persistent().get_ttl(&key)
        });
        let max = env.as_contract(&contract_id, || env.storage().max_ttl());
        assert_eq!(ttl, max);
    }
}
