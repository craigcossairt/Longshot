import { defineEventHandler, setResponseHeaders, setResponseStatus } from "h3";
import { feedbackRetired } from "../../feedback.mjs";

export default defineEventHandler((event) => {
  setResponseHeaders(event, {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  });
  if (event.method === "OPTIONS") {
    setResponseStatus(event, 204);
    return;
  }
  setResponseStatus(event, 410);
  return feedbackRetired;
});
