import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import {createPublicFormLimiter} from "../src/lib/form-guard.ts";
import os from "node:os";
import path from "node:path";
import {downloadPublicPage,isSafePublicHttpUrl,resolvePublicAddress,publicIp} from "../src/lib/outbound-fetch.ts";
import {detectRasterImage,resolvePublicMediaFile,safeMediaRelativePath,readBoundedBytes,writePublicMediaFile} from "../src/lib/media-security.ts";

test("public URL validation denies local/reserved addressing and malformed URL", async () => {
  for (const url of [
    "not-a-url", "file:///fixture", "http://localhost", "http://[::1]/", 
    "http://127.0.0.1/", "https://192.168.1.10/", "http://169.254.1.2/",
    "http://[::ffff:127.0.0.1]/", "https://example.test:8443/", "https://user:pass@example.test/"
  ]) assert.equal(isSafePublicHttpUrl(url).ok,false,url);
  assert.equal(isSafePublicHttpUrl("https://example.test/article").ok,true);
  assert.equal(publicIp("93.184.216.34"),true);
  assert.equal(publicIp("198.18.0.1"),false);
  assert.equal(publicIp("2001:db8::1"),false);
  assert.equal(publicIp("2606:4700:4700::1111"),true);
  await assert.rejects(resolvePublicAddress(new URL("https://example.test"), async()=>[
    {address:"93.184.216.34",family:4},{address:"10.0.0.5",family:4}
  ]), /blocked-dns-address/);
});

test("redirects are resolved independently and transfer is pinned to the checked address", async () => {
  const lookedUp=[], connections=[];
  const fakeResolve=async host=>{lookedUp.push(host);return [{address:host==="second.test"?"1.1.1.1":"93.184.216.34",family:4}]};
  const result=await downloadPublicPage("https://first.test/start",{
    resolve:fakeResolve,
    request:async(url,address)=>{connections.push([url.hostname,address.address]);return url.hostname==="first.test"?
      {status:302,location:"https://second.test/story"}:{status:200,body:new TextEncoder().encode("dummy fixture")}}
  });
  assert.deepEqual(lookedUp,["first.test","second.test"]);
  assert.deepEqual(connections,[["first.test","93.184.216.34"],["second.test","1.1.1.1"]]);
  assert.equal(new TextDecoder().decode(result.body),"dummy fixture");
  let calls=0;
  await assert.rejects(downloadPublicPage("https://first.test/start",{
    resolve:fakeResolve,
    request:async()=>{calls++;return {status:302,location:"http://127.0.0.1/fixture"}}
  }),/blocked-ip/);
  assert.equal(calls,1,"no connection to blocked redirect");
  await assert.rejects(downloadPublicPage("https://first.test/start",{
    resolve:fakeResolve,request:async()=>({status:200,body:new Uint8Array(900001)})
  }),/invalid-response/);
});

test("public media accepts recognized raster bytes, not active document types", async () => {
  assert.equal(detectRasterImage(Uint8Array.of(0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a))?.mime,"image/png");
  assert.equal(detectRasterImage(Uint8Array.of(0xff,0xd8,0xff))?.mime,"image/jpeg");
  assert.equal(detectRasterImage(new TextEncoder().encode("<svg/>")),null);
  assert.equal(detectRasterImage(new TextEncoder().encode("<html>fixture</html>")),null);
  assert.equal(safeMediaRelativePath(["media","test.png"]),path.join("media","test.png"));
  assert.equal(safeMediaRelativePath(["media","..","test.png"]),null);
  assert.equal(safeMediaRelativePath(["media","fixture.txt"]),null);
  assert.equal(safeMediaRelativePath(["other","fixture.png"]),null);
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"tt-media-test-"));
  const outside=await fs.mkdtemp(path.join(os.tmpdir(),"tt-media-outside-"));
  try{
    await fs.mkdir(path.join(root,"media"));
    await fs.writeFile(path.join(root,"media","fixture.png"),"synthetic");
    await fs.writeFile(path.join(outside,"private.png"),"synthetic");
    assert.ok(await resolvePublicMediaFile(root,["media","fixture.png"]));
    assert.equal(await resolvePublicMediaFile(root,["media","..","fixture.png"]),null);
    await fs.symlink(path.join(outside,"private.png"),path.join(root,"media","fixture-link.png"));
    assert.equal(await resolvePublicMediaFile(root,["media","fixture-link.png"]),null);
    await assert.rejects(writePublicMediaFile(root,["media","fixture-link.png"],Buffer.from("dummy")));
    assert.equal(await fs.readFile(path.join(outside,"private.png"),"utf8"),"synthetic");
    await writePublicMediaFile(root,["media","nested","fresh.png"],Buffer.from("dummy"));
    assert.equal(await fs.readFile(path.join(root,"media","nested","fresh.png"),"utf8"),"dummy");
  } finally { await fs.rm(root,{recursive:true,force:true}); await fs.rm(outside,{recursive:true,force:true}); }
});

test("multipart read size is enforced on actual bytes, including streams without Content-Length", async () => {
  const req=new Request("https://test.invalid",{method:"POST",body:new Uint8Array([1,2,3])});
  assert.deepEqual([...new Uint8Array(await readBoundedBytes(req,3))],[1,2,3]);
  const body=new ReadableStream({start(c){c.enqueue(new Uint8Array(4));c.enqueue(new Uint8Array(4));c.close()}});
  await assert.rejects(readBoundedBytes(new Request("https://test.invalid",{method:"POST",body,duplex:"half"}),7),/request-too-large/);
});

test("public contact and appointment budget is bounded even across client keys", () => {
  const allow=createPublicFormLimiter(1000,2,3);
  assert.equal(allow("dummy-a",0),true);
  assert.equal(allow("dummy-a",1),true);
  assert.equal(allow("dummy-a",2),false);
  assert.equal(allow("dummy-b",3),true);
  assert.equal(allow("dummy-c",4),false);
  assert.equal(allow("dummy-c",1004),true);
});
