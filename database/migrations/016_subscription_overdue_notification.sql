-- Migration 016: subscription_overdue email template
-- Run once against the production database
-- The nightly subscription-expiry cron previously flipped a club's
-- subscription status to 'overdue' with zero notification side-effects.

INSERT INTO email_templates (template_key, subject, heading, intro_text, secondary_note, info_title, info_body, button_label, enabled, always_send) VALUES
('subscription_overdue', 'Pretplata kluba {{klub}} je istekla', 'Pretplata je istekla', 'Pozdrav {{ime}}, pretplata kluba {{klub}} je istekla ({{datum}}) i status je promijenjen u "zakašnjelo".', 'Obnovite pretplatu da izbjegnete prekid rada kluba na platformi.', NULL, NULL, 'Pogledaj pretplatu', 1, 1)
ON DUPLICATE KEY UPDATE template_key = template_key;
