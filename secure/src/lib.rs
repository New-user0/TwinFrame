//! One isolated module instance per connection. No plaintext fallback.
use snow::{Builder, HandshakeState, TransportState};
use std::cell::RefCell;
use zeroize::Zeroize;
#[link(wasm_import_module = "env")]
extern "C" {
    fn browser_random(dst: *mut u8, len: usize);
}
#[no_mangle]
unsafe extern "Rust" fn __getrandom_v03_custom(
    dst: *mut u8,
    len: usize,
) -> Result<(), getrandom::Error> {
    browser_random(dst, len);
    Ok(())
}
const LIMIT: usize = 65535;
struct Channel {
    input: Box<[u8]>,
    output: Box<[u8]>,
    handshake: Option<HandshakeState>,
    stream: Option<TransportState>,
}
thread_local! {
 static STATE:RefCell<Channel>=RefCell::new(Channel{
    input:vec![0;LIMIT].into_boxed_slice(),output:vec![0;LIMIT].into_boxed_slice(),handshake:None,stream:None
 });
}
#[no_mangle]
pub extern "C" fn input() -> *mut u8 {
    STATE.with(|s| s.borrow_mut().input.as_mut_ptr())
}
#[no_mangle]
pub extern "C" fn output() -> *mut u8 {
    STATE.with(|s| s.borrow_mut().output.as_mut_ptr())
}
impl Channel {
    fn run(&mut self, op: u32, len: usize) -> Option<usize> {
        let data = self.input.get(..len)?;
        let out = &mut self.output;
        match op {
            0 if len == 64 => {
                let mut h = Builder::new("Noise_IK_25519_ChaChaPoly_BLAKE2s".parse().ok()?)
                    .prologue(b"Twinframe/v2")
                    .ok()?
                    .local_private_key(&data[..32])
                    .ok()?
                    .remote_public_key(&data[32..])
                    .ok()?
                    .build_initiator()
                    .ok()?;
                let n = h.write_message(&[], out).ok()?;
                self.handshake = Some(h);
                Some(n)
            }
            1 => {
                let mut h = self.handshake.take()?;
                if h.read_message(data, out).ok()? != 0 {
                    return None;
                }
                self.stream = Some(h.into_transport_mode().ok()?);
                Some(0)
            }
            2 => self.stream.as_mut()?.write_message(data, out).ok(),
            3 => self.stream.as_mut()?.read_message(data, out).ok(),
            _ => None,
        }
    }
}
#[no_mangle]
pub extern "C" fn process(op: u32, len: usize) -> i32 {
    STATE.with(|s| {
        let mut c = s.borrow_mut();
        let result = c.run(op, len);
        if let Some(slice) = c.input.get_mut(..len) {
            slice.zeroize()
        }
        result.map_or(-1, |n| n as i32)
    })
}
