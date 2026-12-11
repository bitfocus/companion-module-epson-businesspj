## Epson Business PJ
This module will allow you to control Epson's Business/Pro Projector line, specifically the following models:
* EB-L1755U
* EB-Z8150

### Configuration
* Enter the IP address of the device in the instance configuration settings.
* Check if your projector has HTTPS enabled (self-signed certificates are accepted).
* Enter the Web Control login: the user name is usually `EPSONWEB`, the password is the Web Control password set on the projector. Digest and Basic authentication are supported.
* If the connection shows an error, the status text tells you why (login rejected, redirect, timeout, …). Enable verbose logging for more detail.
* Enable and set Update Interval for using Feedback.

### Available commands

* Power On/Off (Press twice for power off)
* Source Selection (HDMI, HDBaseT, DVI-D, SDI, VGA, BNC, Wireless)
* A/V Mute
* Freeze
* Brightness 
* Fade Time (Fade In/Out for A/V Mute)
* Test Pattern
* Save/Load Lens Position
* Focus/Zoom/Shift Action (Only one tick per click -> very slow)

### Available feedbacks

* System Status (Standby, Warm-Up, OK, Cool-down)

### Available Presets

* Power On shortpress and Off with longpress
