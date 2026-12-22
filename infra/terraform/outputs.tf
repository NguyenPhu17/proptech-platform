locals {
  resolved_public_ip  = var.associate_elastic_ip ? aws_eip.app[0].public_ip : aws_instance.app.public_ip
  resolved_public_dns = var.associate_elastic_ip ? aws_eip.app[0].public_dns : aws_instance.app.public_dns
}

output "vpc_id" {
  description = "ID of the dedicated VPC."
  value       = aws_vpc.main.id
}

output "public_subnet_id" {
  description = "ID of the public subnet."
  value       = aws_subnet.public.id
}

output "security_group_id" {
  description = "ID of the application security group (allows only TCP 22, 80, 443)."
  value       = aws_security_group.app.id
}

output "instance_id" {
  description = "EC2 instance ID hosting the PropTech platform."
  value       = aws_instance.app.id
}

output "public_ip" {
  description = "Public IPv4 address (Elastic IP when associate_elastic_ip is true)."
  value       = local.resolved_public_ip
}

output "public_dns" {
  description = "Public DNS name associated with the instance."
  value       = local.resolved_public_dns
}

output "ssh_bootstrap_command" {
  description = "Initial SSH command before Ansible switches operations to the deploy user."
  value       = "ssh ${var.ssh_bootstrap_user}@${local.resolved_public_ip}"
}

output "ansible_inventory_entry" {
  description = "Suggested host entry for infra/ansible/inventory.ini (switch ansible_user=deploy after setup-server.yml)."
  value       = "${local.name_prefix} ansible_host=${local.resolved_public_ip} ansible_user=${var.ssh_bootstrap_user} ansible_port=22"
}
