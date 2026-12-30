import {expect,it} from "vitest";
import {predicateCohorts,expandReaderOrder} from "../src/core/cohorts";
import type {Transaction} from "../src/core/types";

function reader(id:string,commit:number,begin=0):Transaction {
  return {id,commit,begin,ops:[{type:"predicate-read",table:"items",predicate:{column:"active",op:"=",value:true},returnedRows:[]}]};
}

it("isolates time boundaries, zero-length readers and transactions with extra operations",()=>{
  const mixed=reader("mixed",5);
  mixed.ops.push({type:"write",key:"x",value:true});
  const groups=predicateCohorts([reader("A",1),reader("B",2),reader("C",3,1),reader("D",4,4),mixed]);
  expect(groups).toEqual([["A","B"]]);
  expect(expandReaderOrder(["P","B","W","A"],groups)).toEqual(["P","A","B","W"]);
});
