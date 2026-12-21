#!/usr/bin/env python3
# Apply ONLY to a fresh disposable copy of the exact candidate source.
import hashlib, pathlib, sys
target = pathlib.Path(sys.argv[1]).resolve()
if not any(p.startswith("sc956-qa-route-correlation.") for p in target.parts):
    raise SystemExit("DISPOSABLE_COPY_REQUIRED")
if target.name != "gymPublicPinPipeline.realPg.test.ts":
    raise SystemExit("TARGET_REQUIRED")
raw=target.read_bytes()
blob=hashlib.sha1(b"blob "+str(len(raw)).encode()+b"\0"+raw).hexdigest()
if blob!="be78f33258f8faa8d2de15ce02443a42f545843b":
    raise SystemExit("EXACT_SOURCE_MISMATCH")
anchor='      test.each([variants[0], variants[1]])("field booking admin:'
source=raw.decode("utf-8")
insert=(pathlib.Path(__file__).parent/"qa-route-correlation.insert.ts.txt").read_text()
if source.count(anchor)!=1: raise SystemExit("ANCHOR_MISMATCH")
target.write_text(source.replace(anchor,insert+anchor,1))
