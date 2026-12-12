-- Migration 017: outreach_leads
-- Praćenje leadova (potencijalnih klubova) za super admin outreach mailove.

CREATE TABLE IF NOT EXISTS outreach_leads (
  id INT AUTO_INCREMENT PRIMARY KEY,
  club_name VARCHAR(150) NOT NULL,
  contact_name VARCHAR(150) NULL,
  contact_email VARCHAR(150) NOT NULL,
  status ENUM('new','contacted','replied','demo_scheduled','won','lost') NOT NULL DEFAULT 'new',
  notes TEXT NULL,
  next_followup_date DATE NULL,
  last_sent_at TIMESTAMP NULL,
  last_message_id VARCHAR(255) NULL,
  opened_at TIMESTAMP NULL,
  created_by INT NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (created_by) REFERENCES users(id)
);
