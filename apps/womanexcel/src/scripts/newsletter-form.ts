// Shared handler for every `[data-updates-form]` signup (homepage finale, conference 2026).
// Safe to call from several components on one page: each form is only bound once.
const NOT_ACTIVE_MESSAGE =
    "Online form delivery isn’t active right now. Please email connect@rccgcornerstoneassembly.com directly.";
const SUCCESS_MESSAGE =
    "Thanks! We’ve sent your email to our ministry team to add you to the update list.";

export const initNewsletterForms = () => {
    document.querySelectorAll<HTMLFormElement>("[data-updates-form]").forEach((form) => {
        if (form.dataset.bound === "true") return;
        form.dataset.bound = "true";

        const input = form.querySelector<HTMLInputElement>("input[name='email']");
        const honey = form.querySelector<HTMLInputElement>("input[name='website']");
        const source = form.querySelector<HTMLInputElement>("input[name='source']")?.value || "womanexcel-site";
        const submitBtn = form.querySelector<HTMLButtonElement>("button[type='submit']");
        const status = form.querySelector<HTMLElement>("[data-updates-status]");

        const setStatus = (text: string, isError: boolean, emailFallback?: string) => {
            if (!status) return;
            status.textContent = text;
            status.classList.add("is-visible");
            status.classList.toggle("is-error", isError);
            if (emailFallback) {
                const link = document.createElement("a");
                const subject = encodeURIComponent("Add me to the Woman Excel 2027 update list");
                const body = encodeURIComponent(`Please add ${emailFallback} to the Cornerstone Excellent Women & Woman Excel 2027 update list.`);
                link.href = `mailto:connect@rccgcornerstoneassembly.com?subject=${subject}&body=${body}`;
                link.textContent = "Email us directly";
                link.className = "we-status-link";
                status.append(" ", link);
            }
        };

        form.addEventListener("submit", async (event) => {
            event.preventDefault();
            if (!input || !form.reportValidity()) return;

            const email = input.value.trim();
            const originalLabel = submitBtn?.textContent?.trim() || "Notify me";
            if (submitBtn) {
                submitBtn.disabled = true;
                submitBtn.textContent = "Sending…";
            }

            try {
                const res = await fetch("/api/newsletter", {
                    method: "POST",
                    headers: { "Content-Type": "application/json", Accept: "application/json" },
                    body: JSON.stringify({ email, source, website: honey?.value || "" }),
                });
                const isJson = (res.headers.get("content-type") || "").includes("application/json");
                const data = isJson ? await res.json().catch(() => null) : null;
                if (res.ok && data?.ok) {
                    setStatus(data.message || SUCCESS_MESSAGE, false);
                    form.reset();
                } else {
                    setStatus(data?.error || NOT_ACTIVE_MESSAGE, true, email);
                }
            } catch {
                setStatus(
                    "Couldn’t reach the signup server right now — you can send your email directly:",
                    true,
                    email,
                );
            } finally {
                if (submitBtn) {
                    submitBtn.disabled = false;
                    submitBtn.textContent = originalLabel;
                }
            }
        });
    });
};
