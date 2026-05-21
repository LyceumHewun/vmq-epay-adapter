import { expect, test } from "bun:test";
import { epaySignContent, signEpay, signVmqCreateOrder, signVmqCallback, signVmqGetState, verifyVmqCallback } from "../src/signature";

test("epay sign sorts params and excludes empty/sign fields", () => {
  const params = {
    money: "10.00",
    name: "card",
    sign: "bad",
    empty: "",
    pid: "1000",
    out_trade_no: "A1",
  };
  expect(epaySignContent(params)).toBe("money=10.00&name=card&out_trade_no=A1&pid=1000");
  expect(signEpay(params, "key")).toBe("e316aef51525fc4327bc5bedfbace7b5");
});

test("vmq signatures match documented formulas", () => {
  expect(signVmqCreateOrder("1547129707139", "vone666", 2, "0.1", "a7cc8678193ee9c70ae3d75fd04ae6a9"))
    .toBe("2b8b5d58c51203162f14939bdbc46a54");
  expect(signVmqGetState("1547613643141", "7db2d26323dd8ccbb5d130dd6fd21ba0"))
    .toBe("20afb686c1a4231356ca1ac363aaf143");

  const params = {
    payId: "1547130349673",
    param: "vone666",
    type: "2",
    price: "0.1",
    reallyPrice: "0.1",
    sign: signVmqCallback("1547130349673", "vone666", "2", "0.1", "0.1", "83d551f0b3609781a22536ca2658473d"),
  };
  expect(verifyVmqCallback(params, "83d551f0b3609781a22536ca2658473d")).toBe(true);
});
