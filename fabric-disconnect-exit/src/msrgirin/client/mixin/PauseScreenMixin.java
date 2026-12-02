package msrgirin.client.mixin;

import net.minecraft.client.Minecraft;
import net.minecraft.client.gui.screens.PauseScreen;
import net.minecraft.client.multiplayer.ServerData;
import net.minecraft.client.multiplayer.resolver.ServerAddress;
import net.minecraft.network.chat.Component;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Redirect;

@Mixin(PauseScreen.class)
abstract class PauseScreenMixin {
    @Redirect(
        method = "lambda$createPauseMenu$11()V",
        at = @At(value = "INVOKE", target = "Lnet/minecraft/client/Minecraft;disconnectFromWorld(Lnet/minecraft/network/chat/Component;)V"),
        require = 0
    )
    private void msrgirin$disconnectAndExit(Minecraft minecraft, Component reason) {
        String target = System.getProperty("msrgirin.disconnectServer");
        ServerData currentServer = minecraft.getCurrentServer();
        boolean shouldExit = false;
        if (target != null && currentServer != null && !minecraft.isLocalServer()) {
            ServerAddress launchAddress = ServerAddress.parseString(target);
            ServerAddress currentAddress = ServerAddress.parseString(currentServer.ip);
            shouldExit = launchAddress.getHost().equalsIgnoreCase(currentAddress.getHost())
                && launchAddress.getPort() == currentAddress.getPort();
        }

        minecraft.disconnectFromWorld(reason);
        if (shouldExit) {
            minecraft.stop();
        }
    }
}
