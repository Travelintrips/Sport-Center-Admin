import { describe, expect, it } from "@jest/globals";
import { directoryMembership, directoryAccess, type DirectoryReconciliation } from "../../../../sport-center/src/lib/x904DirectoryState";

const user={user_pin:"10",display_name:"Member A",device_uid:344,device_role:0};
const linked={membership_id:123,status:"verified",membership_exists:true,membership_status:"active"};
const reconcile:DirectoryReconciliation={match_count:1,membership_status:"active",mapped_membership_id:null,verified_mapping_status:null};
const now=Date.parse("2026-12-09T14:30:00Z");
const observedAt=new Date(now-1000).toISOString();
const sdkUser={user_pin:"10",device_uid:344,identityMatched:true,device_group:1,enabled:true};
const sdk={available:true,observedAt,users:[sdkUser]};

describe("directory classification uses verified membership in the current environment",()=>{
  it("labels an existing verified mapping as member even if a name candidate is absent",()=>{
    expect(directoryMembership(user,linked,{...reconcile,match_count:0})).toEqual({kind:"member",label:"Member aktif"});
  });
  it("keeps verified expired identity separate from active membership",()=>{
    expect(directoryMembership(user,{...linked,membership_status:"expired"})).toEqual({kind:"member",label:"Member expired"});
  });
  it("does not show a verified member for a dangling or unproven membership link",()=>{
    for(const membership_exists of [false,undefined])expect(directoryMembership(user,{...linked,membership_exists}).kind).toBe("unknown");
  });
  it("does not treat unverified mappings as nonmember or member",()=>{
    expect(directoryMembership(user,{...linked,status:"review_required"},{...reconcile,match_count:0})).toEqual({kind:"unknown",label:"Mapping perlu verifikasi"});
  });
  it("uses canonical mapped status before a different name candidate status",()=>{
    expect(directoryMembership(user,undefined,{...reconcile,mapped_membership_id:123,verified_mapping_status:"verified",mapped_membership_exists:true,mapped_membership_status:"expired"})).toEqual({kind:"member",label:"Member expired"});
  });
  it("rejects dangling reconciled mappings",()=>{
    expect(directoryMembership(user,undefined,{...reconcile,mapped_membership_id:123,verified_mapping_status:"verified",mapped_membership_exists:false}).kind).toBe("unknown");
  });
  it("never promotes an ambiguous or unique name-only candidate",()=>{
    for(const match_count of [1,2])expect(directoryMembership(user,undefined,{...reconcile,match_count}).kind).toBe("unknown");
  });
  it("marks unmatched ordinary identities only as indicative nonmembers",()=>{
    expect(directoryMembership(user,undefined,{...reconcile,match_count:0}).kind).toBe("nonmember");
  });
  it("keeps device administrators outside membership classification",()=>{
    expect(directoryMembership({...user,device_role:14},linked).kind).toBe("unknown");
  });
  it("handles unavailable membership sources without treating all users as nonmembers",()=>{
    expect(directoryMembership(user).kind).toBe("unknown");
    expect(directoryMembership({...user,display_name:"VIS 006"})).toEqual({kind:"nonmember",label:"Kartu pengunjung"});
  });
});

describe("access badges require fresh identity-matched enabled SDK state",()=>{
  it("shows Group 1 allowed only for a fresh matching enabled account",()=>{
    expect(directoryAccess(user,sdk,{now})).toEqual({state:"allowed",detail:null});
  });
  it("shows Group 2 held without equating it to a disabled account",()=>{
    expect(directoryAccess(user,{...sdk,users:[{...sdkUser,device_group:2}]},{now})).toEqual({state:"suspended",detail:null});
  });
  it("never labels disabled Group 1 allowed",()=>{
    const result=directoryAccess(user,{...sdk,users:[{...sdkUser,enabled:false}]},{now});
    expect(result.state).toBe("unknown");expect(result.detail).toContain("nonaktif");
  });
  it.each([now-300000,now+1,NaN])("rejects stale/future/invalid snapshot %s",time=>{
    const stamp=Number.isFinite(time)?new Date(time).toISOString():"invalid";
    expect(directoryAccess(user,{...sdk,observedAt:stamp},{now}).state).toBe("unknown");
  });
  it("keeps a stale matched group visible only as historical information",()=>{
    const result=directoryAccess(user,{...sdk,observedAt:new Date(now-300000).toISOString()},{now});
    expect(result).toEqual({state:"unknown",detail:"Snapshot mesin kedaluwarsa; grup terakhir: 1"});
    const changed=directoryAccess(user,{...sdk,observedAt:new Date(now-300000).toISOString(),users:[{...sdkUser,device_uid:345}]},{now});
    expect(changed.detail).not.toContain("grup terakhir");
  });
  it("distinguishes unavailable records, request failures and loading",()=>{
    expect(directoryAccess(user,{...sdk,available:false},{now}).detail).toContain("belum dibaca");
    expect(directoryAccess(user,sdk,{now,failed:true}).detail).toContain("gagal dibaca");
    expect(directoryAccess(user,undefined,{now,loading:true}).detail).toContain("Memuat");
  });
  it("never treats mismatched PIN/UID/name evidence or unknown groups as allowed",()=>{
    for(const users of [[],[{...sdkUser,device_uid:345}],[{...sdkUser,identityMatched:false}],[{...sdkUser,device_group:3}]])
      expect(directoryAccess(user,{...sdk,users},{now}).state).toBe("unknown");
  });
  it("keeps pending command state distinct until the follow-up read completes",()=>{
    expect(directoryAccess(user,sdk,{now,pending:true}).state).toBe("pending");
    expect(directoryAccess(user,undefined,{now,pending:true}).state).toBe("pending");
  });
});
