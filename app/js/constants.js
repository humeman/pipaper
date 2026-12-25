// Protocol constants. These MUST match controller/controller/{receiver,crypto}.py.

export const SERVICE_UUID = "7fe70d7a-a4a2-4678-9ee3-24f1f67028a0";

// Characteristic roles -> UUIDs. The rest of the code only uses the role names.
export const CHARACTERISTICS = Object.freeze({
  SESSION: "045d6273-9b50-46a3-b53b-fb6403f6899f", // read:  start a session; returns salt || mtu
  DATA:    "f4dc3e7f-961f-4c5e-934b-21b107f6137e", // write: [flags][sid][chunk] of an encrypted request
  STATUS:  "50ae7e65-64fb-4367-9c8d-aa9eaead89c5", // read:  "<sid hex>:<STATE>[:<extra>]" (plaintext)
  RESP:    "1b8a00fb-b31a-4caf-a774-34503becbcf8", // read:  [sid][total u32][offset u32][bytes] of the encrypted response
  RESP_I:  "5646c6ac-107e-41bc-8b94-79cac18ec64e", // write: [sid][offset u32], selects which RESP slice to read
});

// --- SESSION characteristic value
export const SALT_LENGTH = 16;
export const SID_LENGTH = 8;              // the session id is the first 8 bytes of the salt
export const MTU_FIELD_LENGTH = 4;        // big-endian u32 appended after the salt

// --- pairing code
export const CODE_LENGTH = 12;
export const CODE_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"; // no i, l, o, 0, 1

// --- crypto
export const PBKDF2_ITERATIONS = 600000;
export const HKDF_INFO = "pipaper 1";          // controller crypto._HKDF_INFO
export const KEY_LENGTH = 32;
export const IV_LENGTH = 12;
export const TAG_LENGTH = 16;

// --- DATA chunks: [flags: 1][sid: 8][payload]
export const FLAG_FIRST = 1;
export const FLAG_LAST = 2;
export const DATA_HEADER_LENGTH = 1 + SID_LENGTH;

// --- RESP chunks: [sid: 8][total: 4][offset: 4][data]
export const RESP_HEADER_LENGTH = SID_LENGTH + 4 + 4;
export const RESP_INDEX_LENGTH = SID_LENGTH + 4;

// --- BLE limits
export const MIN_MTU = 23;                // ATT default; what we assume if the Pi reports less
export const ATT_OVERHEAD = 3;            // a write request carries MTU - 3 bytes of value
export const MAX_ATTRIBUTE_LENGTH = 512;  // longest value a characteristic can hold

// --- sizes the Pi enforces / that we enforce on what it sends
export const MAX_REQUEST_LENGTH = 65536;  // receiver._MAX_RX_SIZE (encrypted frame)
// A get_config answer is a whole program (as big as the largest request) plus a little envelope, so it
// can run a few bytes past MAX_REQUEST_LENGTH.
export const MAX_RESPONSE_LENGTH = 131072;

// --- Pi-side states as they appear in STATUS
export const PI_STATE = Object.freeze({
  IDLE: "IDLE",
  WAITING: "WAITING",
  OK: "OK",
  CLOSED: "CLOSED",
});
