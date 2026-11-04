"""Streamlit view using the existing shell; no independent route or public API."""

from datetime import datetime
from uuid import uuid4
from zoneinfo import ZoneInfo

import streamlit as st

from services.ai_assistant.access import Settings, authorize, AssistantUnavailable


def render_ai_assistant():
    st.subheader("AI Assistant")
    try:
        settings = Settings.load()
        identity = authorize(
            str(st.session_state.get("pf_session_token") or ""), settings
        )
    except Exception:
        st.session_state.pop("_pf_ai", None)
        st.info(
            "The assistant is unavailable for this account or has not been enabled."
        )
        return
    try:
        from services.ai_assistant.runtime import conversation, submit
    except ImportError:
        st.info(
            "Install the assistant dependencies from requirements.txt on the server."
        )
        return
    st.caption(
        "Personal Admin assistant • Reads verified records and prepares drafts for your review."
    )
    local = conversation(st.session_state, identity)
    if not settings.api_key or not settings.model:
        st.info(
            "Server setup is needed: configure OPENAI_API_KEY and PROCUREFLOW_AI_MODEL. Procurement remains available."
        )
        return
    today = datetime.now(ZoneInfo("Africa/Lagos")).date()
    st.caption(
        f"Today: {today.isoformat()} (Africa/Lagos). Examples: “What needs my attention today?”, “Investigate request ID 42”, “Summarise spending from 2026-10-01 to 2026-10-31”, “Draft a follow-up for request ID 42”."
    )
    st.caption(
        "Use request IDs and reporting dates. Do not enter passwords, bank details or private personal information. Answers use fresh records; chat history is limited to this browser session."
    )
    if st.button("Clear conversation", key="ai_clear"):
        st.session_state.pop("_pf_ai", None)
        st.rerun()
    with st.form("pf_ai_question", clear_on_submit=True):
        question = st.text_area("Question", max_chars=2000, key="pf_ai_question_text")
        submitted = st.form_submit_button("Ask assistant", type="primary")
    if submitted and question.strip():
        # Only the form-submit event invokes the model. Autorefresh/navigation reruns
        # render saved results. A reservation protects the same ID across retries.
        run_id = uuid4().hex
        try:
            with st.spinner("Checking records…"):
                submit(
                    st.session_state,
                    f"Today in Africa/Lagos: {today.isoformat()}. {question}",
                    run_id,
                )
        except AssistantUnavailable as exc:
            st.warning(str(exc))
        except Exception:
            st.warning(
                "The assistant is unavailable or access has changed. Procurement remains available."
            )
        try:
            authorize(
                str(st.session_state.get("pf_session_token") or ""), Settings.load()
            )
        except Exception:
            st.session_state.pop("_pf_ai", None)
            return
    for message in local["messages"]:
        with st.chat_message("user"):
            st.text(message["question"])
        with st.chat_message("assistant"):
            result = message["result"]
            if "error" in result:
                st.warning(result["error"])
                continue
            answer = result["answer"]
            for key, label in [
                ("summary", "Summary from records — AI wording"),
                ("interpretations", "Interpretations — review required"),
                ("drafts", "Follow-up drafts — not sent"),
            ]:
                if answer[key]:
                    st.markdown(f"**{label}**")
                    for item in answer[key]:
                        # Plain text prevents external Markdown images/HTML/links.
                        st.text(
                            item["text"] + " [" + ", ".join(item["evidence_ids"]) + "]"
                        )
            for limitation in answer["limitations"]:
                st.caption(limitation)
            for evidence in result["evidence"]:
                st.caption(
                    f"{evidence['evidence_id']} · {evidence['tool']} · Period: {evidence['period']} · Retrieved: {evidence['retrieved_at']}"
                )
                with st.expander(f"Verified records — {evidence['evidence_id']}"):
                    st.json(evidence["recorded_facts"])
