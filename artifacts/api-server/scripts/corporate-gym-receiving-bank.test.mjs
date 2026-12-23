import test from "node:test";
import assert from "node:assert/strict";
import {corporateReceivingBankMatches as matches} from "../src/services/corporateGymReceivingBank.ts";
test("approved account number identity accepts only exact canonical ID",()=>{
 assert.equal(matches("17",17),true);
 assert.equal(matches("17","17"),true);
 assert.equal(matches("17",2),false);
});
test("configuration absent or malformed fails closed",()=>{
 for(const invalid of [undefined,null,"","017","17 ","+17","1e1",0,-17,17.5,Infinity,9007199254740992,true,{}])
  assert.equal(matches(invalid,17),false);
});
test("candidate identity malformed or unsafe fails closed",()=>{
 for(const invalid of [undefined,null,"","017","17 ","+17","1e1",0,-17,17.5,Infinity,9007199254740992,true,{}])
  assert.equal(matches("17",invalid),false);
});
